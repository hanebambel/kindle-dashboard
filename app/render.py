"""Dashboard render pipeline: widget fetch -> Jinja HTML -> WeasyPrint PDF ->
pypdfium2 raster -> grayscale PNG. (WeasyPrint 53+ has no PNG output, hence
the PDF hop.)"""
import asyncio
import io
import json
import threading
import time
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from jinja2 import Environment, FileSystemLoader, select_autoescape
from PIL import Image
from weasyprint import HTML
from weasyprint.text.fonts import FontConfiguration

from app import theme as theme_mod
from app.widgets import WidgetError, get_widget
from app.zones import BACK_STRIP_HEIGHT


TEMPLATES_DIR = Path(__file__).parent / "templates"
STATIC_DIR = Path(__file__).parent / "static"
_FONTS_BASE_URL = (STATIC_DIR / "fonts").resolve().as_uri()
ZOOM_FACTOR = 2.5  # widget font scale in the full-screen zoom view
_env = Environment(
    loader=FileSystemLoader(TEMPLATES_DIR),
    autoescape=select_autoescape(["html"]),
    enable_async=True,
)

# ponytail: unbounded, but keyed by widget config so it holds one entry per
# configured widget; add eviction if configs churn a lot.
_cache: dict[tuple[str, str], tuple[float, dict[str, Any]]] = {}


def _resolve_theme(dashboard: dict[str, Any]) -> dict[str, Any]:
    return theme_mod.resolve(dashboard.get("theme"), fonts_base=_FONTS_BASE_URL)


BACK_LABELS = {"en": "back", "de": "zurück"}


async def _fetch_ctx(widget_cfg: dict[str, Any], lang: str) -> tuple[str, dict[str, Any]]:
    """Return (template, ctx) for a widget, reusing a fresh cached ctx. Raises on failure."""
    widget = get_widget(widget_cfg["type"])
    # Schema defaults apply here too, not just in the editor form, so a widget
    # that was never opened in the editor still gets them.
    props = widget.config_schema.get("properties", {})
    cfg = {**{k: p["default"] for k, p in props.items() if "default" in p},
           **widget_cfg.get("config", {}),
           "lang": lang}  # dashboard language; part of the cache key below
    missing = [props.get(k, {}).get("title", k)
               for k in widget.config_schema.get("required", []) if cfg.get(k) in (None, "")]
    if missing:
        raise WidgetError(f"not configured: {', '.join(missing)}")
    ttl = getattr(widget, "cache_ttl", 0)
    key = (widget_cfg["type"], json.dumps(cfg, sort_keys=True))
    hit = _cache.get(key)
    if ttl and hit and hit[0] > time.monotonic():
        return widget.template, hit[1]
    ctx = await widget.fetch(cfg)
    if ttl:
        _cache[key] = (time.monotonic() + ttl, ctx)
    return widget.template, ctx


async def _render_body(widget_cfg: dict[str, Any], lang: str = "en") -> tuple[str, str | None]:
    """Return (body_html, error). Errors are per-widget so one bad widget never
    breaks the whole dashboard."""
    try:
        template, ctx = await _fetch_ctx(widget_cfg, lang)
        return await _env.get_template(template).render_async(**ctx), None
    except Exception as exc:  # noqa: BLE001
        return "", str(exc) or type(exc).__name__


async def render_dashboard_html(dashboard: dict[str, Any]) -> str:
    lang = dashboard.get("lang", "en")
    bodies = await asyncio.gather(*[_render_body(w, lang) for w in dashboard["widgets"]])
    items = [
        {"pos": w["pos"], "body": body, "error": error}
        for w, (body, error) in zip(dashboard["widgets"], bodies)
    ]
    return await _env.get_template("dashboard.html").render_async(
        width=dashboard["size"]["w"],
        height=dashboard["size"]["h"],
        cols=dashboard["grid"]["cols"],
        rows=dashboard["grid"]["rows"],
        items=items,
        theme=_resolve_theme(dashboard),
    )


async def render_zoom_html(dashboard: dict[str, Any], widget_id: str) -> str:
    widget_cfg = next((w for w in dashboard["widgets"] if w["id"] == widget_id), None)
    if widget_cfg is None:
        raise KeyError(f"widget {widget_id!r} not in dashboard {dashboard['name']!r}")
    lang = dashboard.get("lang", "en")
    body, error = await _render_body(widget_cfg, lang)
    height = dashboard["size"]["h"]
    return await _env.get_template("zoom.html").render_async(
        width=dashboard["size"]["w"],
        height=height,
        body_h=height - BACK_STRIP_HEIGHT,
        strip_h=BACK_STRIP_HEIGHT,
        body=body,
        error=error,
        zoom_factor=ZOOM_FACTOR,
        back_label=BACK_LABELS.get(lang, "back"),
        theme=_resolve_theme(dashboard),
    )


_GRAY16 = Image.new("P", (1, 1))
_GRAY16.putpalette([v for i in range(16) for v in (i * 17,) * 3])


# One FontConfiguration for the process: it skips @font-face files it has
# already loaded. A fresh one per render re-decompresses every bundled WOFF2 in
# pure Python (over half the render time measured on a Mac). Renders run in
# worker threads, hence the lock (they are CPU-bound, so serializing costs nothing).
_font_config = FontConfiguration()
_RENDER_LOCK = threading.Lock()


def _write_pdf(html: str) -> bytes:
    global _font_config
    try:
        return HTML(string=html).write_pdf(font_config=_font_config)
    except OSError:
        # The config keeps its decoded fonts in a temp folder. If the OS cleaned
        # that up, every render would fail until restart: start over once.
        _font_config = FontConfiguration()
        return HTML(string=html).write_pdf(font_config=_font_config)


def _html_to_gray_png(html: str, width: int, height: int, dither: str) -> bytes:
    with _RENDER_LOCK:
        pdf = pdfium.PdfDocument(_write_pdf(html))
    # WeasyPrint lays out at 96 CSS px/inch; PDF points are 1/72 inch.
    img = pdf[0].render(scale=96 / 72).to_pil().convert("L")
    if img.size != (width, height):
        img = img.resize((width, height), Image.Resampling.LANCZOS)
    if dither == "fs":
        img = img.convert("1", dither=Image.Dither.FLOYDSTEINBERG).convert("L")
    elif dither == "gray16":
        # Kindle e-ink shows 16 grey levels: snap to 0, 17, 34 … 255 with FS dithering.
        # quantize() mis-maps "L" input, so go through RGB.
        img = img.convert("RGB").quantize(palette=_GRAY16, dither=Image.Dither.FLOYDSTEINBERG).convert("L")
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


async def _to_png(dashboard: dict[str, Any], html: str) -> bytes:
    return await asyncio.to_thread(
        _html_to_gray_png, html,
        dashboard["size"]["w"], dashboard["size"]["h"], dashboard.get("dither", "fs"),
    )


async def render_dashboard_png(dashboard: dict[str, Any]) -> bytes:
    return await _to_png(dashboard, await render_dashboard_html(dashboard))


async def render_zoom_png(dashboard: dict[str, Any], widget_id: str) -> bytes:
    return await _to_png(dashboard, await render_zoom_html(dashboard, widget_id))
