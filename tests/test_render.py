import io

import pytest
from freezegun import freeze_time
from PIL import Image

from app.render import render_dashboard_html, render_dashboard_png


CLOCK_DASHBOARD = {
    "name": "test",
    "size": {"w": 758, "h": 1024},
    "grid": {"cols": 12, "rows": 16},
    "dither": "none",
    "widgets": [
        {
            "id": "w1",
            "type": "clock",
            "pos": {"x": 0, "y": 0, "w": 12, "h": 4},
            "config": {"format": "HH:mm"},
        }
    ],
}


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_html_contains_widget_content() -> None:
    html = await render_dashboard_html(CLOCK_DASHBOARD)
    assert "09:00" in html
    assert "2026-05-20" in html
    # Layout should be present
    assert "grid-column" in html or "grid-area" in html


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_png_dimensions_and_mode() -> None:
    png_bytes = await render_dashboard_png(CLOCK_DASHBOARD)
    img = Image.open(io.BytesIO(png_bytes))
    assert img.size == (758, 1024)
    assert img.mode == "L"


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_png_dither_modes() -> None:
    no_dither = await render_dashboard_png({**CLOCK_DASHBOARD, "dither": "none"})
    fs_dither = await render_dashboard_png({**CLOCK_DASHBOARD, "dither": "fs"})
    assert Image.open(io.BytesIO(no_dither)).mode == "L"
    assert Image.open(io.BytesIO(fs_dither)).mode == "L"


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_html_emits_default_theme_when_unset() -> None:
    html = await render_dashboard_html(CLOCK_DASHBOARD)
    assert "--font-family" in html
    assert "Inter" in html
    # Default preset uses thin borders (1px solid #000)
    assert "1px solid #000" in html


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_html_uses_preset_theme() -> None:
    dash = {**CLOCK_DASHBOARD, "theme": {"preset": "editorial"}}
    html = await render_dashboard_html(dash)
    assert "Source Serif 4" in html
    # editorial has border_style=none
    assert "--border: none" in html


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_html_applies_theme_override() -> None:
    dash = {**CLOCK_DASHBOARD, "theme": {"preset": "editorial", "font_family": "JetBrains Mono"}}
    html = await render_dashboard_html(dash)
    assert "JetBrains Mono" in html


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_html_isolates_widget_errors() -> None:
    dashboard = {
        "name": "broken",
        "size": {"w": 758, "h": 1024},
        "grid": {"cols": 12, "rows": 16},
        "dither": "none",
        "widgets": [
            {
                "id": "w1",
                "type": "nonexistent",
                "pos": {"x": 0, "y": 0, "w": 6, "h": 4},
                "config": {},
            },
            {
                "id": "w2",
                "type": "clock",
                "pos": {"x": 6, "y": 0, "w": 6, "h": 4},
                "config": {"format": "HH:mm"},
            },
        ],
    }
    html = await render_dashboard_html(dashboard)
    # Failing widget renders an error cell instead of the whole render failing
    assert "widget-error" in html
    # Other widgets still rendered
    assert "clock-time" in html
    # Layout still emitted
    assert "grid-column" in html


@pytest.mark.asyncio
async def test_widget_ctx_cached_within_ttl(monkeypatch) -> None:
    from app import render
    from app.widgets import REGISTRY

    calls = []

    class Counting:
        type = "counting"
        template = "widgets/clock.html"
        config_schema = {}
        cache_ttl = 60

        async def fetch(self, cfg):
            calls.append(cfg)
            return {"time": "12:00", "date": "x"}

    monkeypatch.setitem(REGISTRY, "counting", Counting)
    monkeypatch.setattr(render, "_cache", {})
    dash = {**CLOCK_DASHBOARD, "widgets": [{**CLOCK_DASHBOARD["widgets"][0], "type": "counting"}]}
    await render_dashboard_html(dash)
    await render_dashboard_html(dash)
    assert len(calls) == 1


def test_gray16_snaps_to_sixteen_kindle_levels() -> None:
    from app.render import _html_to_gray_png
    html = ('<html><body style="margin:0;background:linear-gradient(90deg,#000,#fff);'
            'width:758px;height:1024px"></body></html>')
    png = _html_to_gray_png(html, 758, 1024, "gray16")
    levels = {c for _, c in Image.open(io.BytesIO(png)).getcolors()}
    assert levels <= {i * 17 for i in range(16)}
    assert len(levels) > 8  # a gradient really uses the intermediate greys
    white = _html_to_gray_png('<html><body style="margin:0"></body></html>', 758, 1024, "gray16")
    assert Image.open(io.BytesIO(white)).getcolors() == [(758 * 1024, 255)]


@pytest.mark.asyncio
async def test_fonts_are_loaded_once_not_per_render(monkeypatch) -> None:
    from weasyprint.text import fonts

    await render_dashboard_png(CLOCK_DASHBOARD)  # warm-up loads the bundled fonts
    calls = []
    real = fonts.woff2.decompress
    monkeypatch.setattr(fonts.woff2, "decompress", lambda *a, **k: (calls.append(1), real(*a, **k))[1])
    await render_dashboard_png(CLOCK_DASHBOARD)
    assert calls == []


@pytest.mark.asyncio
@freeze_time("2026-05-20 09:00:00")
async def test_render_survives_font_temp_folder_cleanup() -> None:
    import shutil

    from app import render

    before = await render_dashboard_png(CLOCK_DASHBOARD)
    shutil.rmtree(render._font_config._folder)
    assert await render_dashboard_png(CLOCK_DASHBOARD) == before


@pytest.mark.asyncio
async def test_unconfigured_widget_names_missing_fields() -> None:
    dash = {**CLOCK_DASHBOARD, "widgets": [
        {"id": "w1", "type": "iobroker", "pos": {"x": 0, "y": 0, "w": 6, "h": 4}, "config": {}},
    ]}
    html = await render_dashboard_html(dash)
    assert "not configured: State ID, Label" in html


@pytest.mark.asyncio
async def test_schema_defaults_reach_fetch(monkeypatch) -> None:
    from app.widgets.iobroker import IobrokerStateWidget

    seen = {}

    async def fake_fetch(self, cfg):
        seen.update(cfg)
        return {"value": "1", "label": cfg["label"], "unit": cfg["unit"]}

    monkeypatch.setattr(IobrokerStateWidget, "fetch", fake_fetch)
    dash = {**CLOCK_DASHBOARD, "widgets": [
        {"id": "w1", "type": "iobroker", "pos": {"x": 0, "y": 0, "w": 6, "h": 4},
         "config": {"state_id": "defaults.test", "label": "X"}},
    ]}
    await render_dashboard_html(dash)
    assert seen["base_url"] == "http://localhost:8087"
