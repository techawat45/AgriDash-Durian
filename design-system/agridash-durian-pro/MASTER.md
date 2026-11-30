# Design System Master File — AgriDash Durian Pro (OLED Glassmorphism v5.0)

> **Reference Aesthetic:** Crypto Wallet Demo (OLED Deep Dark + Frosted Glassmorphism + Bento Grid) adapted for Smart Precision Durian Agriculture.
> **Generated & Refined via:** `ui-ux-pro-max` skill

---

## 1. Color & Frosted Glass Surface System

| Token / Role | Dark Mode (Default OLED) | Light Mode (High-Contrast Outdoor Toggle) | CSS Variable |
|--------------|--------------------------|-------------------------------------------|--------------|
| Deep Canvas | `#0A0E17` | `#F5F8F5` | `--bg-app` |
| Ambient Glow 1 (Emerald) | `rgba(16, 185, 129, 0.16)` | `rgba(16, 185, 129, 0.08)` | `body::before` |
| Ambient Glow 2 (Cyan) | `rgba(6, 182, 212, 0.12)` | `rgba(6, 182, 212, 0.06)` | `body::after` |
| Frosted Card Surface | `rgba(255, 255, 255, 0.03)` + `blur(24px)` | `rgba(255, 255, 255, 0.92)` | `--bg-surface` |
| Elevated Glass (Header / Sheet) | `rgba(10, 14, 23, 0.68)` + `blur(24px)` | `rgba(255, 255, 255, 0.88)` | `--bg-header` |
| Subtle Interactive Glass | `rgba(255, 255, 255, 0.055)` | `#F0F5F1` | `--bg-subtle` |
| Luminous Hairline Border | `rgba(255, 255, 255, 0.10)` | `#DFE8E1` | `--border-subtle` |
| Accent & Primary CTA | `linear-gradient(135deg, #059669 0%, #0891b2 100%)` | Same Emerald-to-Cyan | `--accent-cta-gradient` |
| Hero / Metric Gradient | `linear-gradient(135deg, #34d399 0%, #22d3ee 100%)` | `#047857` | `--text-hero-gradient` |
| Tree Health Critical / Alert | `#FB7185` / `#F59E0B` | `#BE123C` / `#B45309` | `--text-expense` / `--text-warn` |
| Primary Foreground | `#F8FAFC` | `#0D1F16` | `--text-primary` |
| Muted Foreground | `#94A3B8` | `#5B7265` | `--text-muted` |

## 2. Typography & Hierarchy (Fastwork Style Pair)
- **Headings / Navbar / Card Titles:** `'Prompt', 'Noto Sans Thai', sans-serif` (weights `500, 600, 700`, `line-height: 1.38`)
- **Body / UI / Buttons / Tables:** `'Inter', 'Noto Sans Thai', sans-serif` (weights `400, 500, 600, 700`, `line-height: 1.65` / `leading-relaxed`)
- **KPI Numerals / Prices / Rai-Ngan-Wah:** `'Inter'` with `tabular-nums` (`font-variant-numeric: tabular-nums`) for clean vertical digit alignment
- **KPI Card Hierarchy:** Large sharp balance/metric numeral (`1.85rem`–`2.05rem`), muted label header, and a frosted **Pill Badge** (`.kpi-trend`) underneath indicating `+ / -` percentage or orchard status — zero thick opaque left borders.

## 3. Layout & Components
- **Floating Glass Header:** Detached sticky rounded-2xl pill navbar (`border: 1px solid rgba(255,255,255,0.12)`, `backdrop-filter: blur(24px)`) with logo left, centered pill tabs, and cloud sync + auth controls right.
- **GIS Action Dock:** 5 rounded-square glass icon buttons aligned horizontally (`grid-template-columns: repeat(5, minmax(0, 1fr))`) modeled after Send / Receive / Swap / Bridge controls.
- **Translucent Tables:** Zero thick solid table borders; transparent rows separated by `1px solid rgba(255,255,255,0.06)` dividers and soft frosted hover states.

## 4. Iconography & Accessibility Rules (Strict)
- **Zero Unicode Emojis** anywhere in the UI HTML or JS output — every icon renders cleanly via **Lucide Icons** (`svg.lucide`).
- All interactive controls include `cursor: pointer`, visible `:focus-visible` ring, `>= 4.5:1` text contrast, `@media (prefers-reduced-motion: reduce)`, and zero horizontal overflow on `390px`, `768px`, `1280px`, `1440px`.
