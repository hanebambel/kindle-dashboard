/** Dashboard themes: a preset plus optional overrides per field, resolved to CSS values. */

/** Bundled fonts. The renderer knows no others, so there are no system fallbacks to list. */
export const FONTS: Record<string, string> = {
    Inter: "'Inter'",
    'Source Serif 4': "'Source Serif 4', 'Inter'",
    Lora: "'Lora', 'Inter'",
    'JetBrains Mono': "'JetBrains Mono', 'Inter'",
};

export const BORDERS: Record<string, { border: string; divider: string }> = {
    none: { border: 'none', divider: 'none' },
    thin: { border: '1px solid #000', divider: '1px solid #000' },
    divider: { border: 'none', divider: '1px solid #000' },
    boxed: { border: '2px solid #000', divider: '1px solid #000' },
};

export const DENSITIES: Record<string, string> = { dense: '2px', normal: '4px', roomy: '8px' };

export const PRESETS: Record<
    string,
    { label: string; font_family: string; font_scale: number; border_style: string; density: string }
> = {
    default: { label: 'Default', font_family: 'Inter', font_scale: 1, border_style: 'thin', density: 'normal' },
    editorial: {
        label: 'Editorial',
        font_family: 'Source Serif 4',
        font_scale: 1.1,
        border_style: 'none',
        density: 'roomy',
    },
    terminal: {
        label: 'Terminal',
        font_family: 'JetBrains Mono',
        font_scale: 0.95,
        border_style: 'thin',
        density: 'dense',
    },
    soft: { label: 'Soft', font_family: 'Inter', font_scale: 1.05, border_style: 'divider', density: 'roomy' },
};

export interface Theme {
    preset?: string | null;
    font_family?: string | null;
    font_scale?: number | null;
    border_style?: string | null;
    density?: string | null;
    /** Accepted because older dashboards may carry it, but not used: only bundled fonts are rendered. */
    custom_font_url?: string | null;
}

const CHOICES: Record<string, object> = {
    preset: PRESETS,
    font_family: FONTS,
    border_style: BORDERS,
    density: DENSITIES,
};

/** Returns what is wrong with a theme object, or null. */
export function themeError(theme: unknown): string | null {
    if (theme === null || theme === undefined) {
        return null;
    }
    if (typeof theme !== 'object' || Array.isArray(theme)) {
        return 'theme must be an object';
    }
    for (const [key, value] of Object.entries(theme)) {
        if (key === 'custom_font_url' || ((key in CHOICES || key === 'font_scale') && value === null)) {
            continue;
        }
        if (key === 'font_scale') {
            if (typeof value !== 'number' || !(value >= 0.5 && value <= 2)) {
                return 'font_scale must be a number between 0.5 and 2.0';
            }
        } else if (!Object.hasOwn(CHOICES, key)) {
            return `unknown theme key: ${key}`;
        } else if (typeof value !== 'string' || !Object.hasOwn(CHOICES[key]!, value)) {
            return `unknown ${key}: ${JSON.stringify(value)}`;
        }
    }
    return null;
}

export function resolveTheme(theme: Theme | null | undefined): {
    font_family_css: string;
    font_scale: number;
    border: string;
    divider: string;
    cell_padding: string;
} {
    const preset = PRESETS[theme?.preset || 'default'] ?? PRESETS.default!;
    const border = BORDERS[theme?.border_style || preset.border_style]!;
    return {
        font_family_css: FONTS[theme?.font_family || preset.font_family]!,
        font_scale: theme?.font_scale ?? preset.font_scale,
        border: border.border,
        divider: border.divider,
        cell_padding: DENSITIES[theme?.density || preset.density]!,
    };
}
