use super::*;

impl State {
    pub(super) fn grid_runs_from(&self, cells: &[GridCell]) -> Vec<GridRun> {
        grid_runs_from(cells, &self.colors, self.foreground, self.background)
    }
}

fn convert_style(
    raw_style: termlevel_ghostty_vt::Style,
    colors: &Colors,
    foreground: Rgb,
    background: Rgb,
) -> TerminalStyle {
    let mut style = TerminalStyle::default();
    let convert = |color, effective: Rgb, default: Rgb| match color {
        StyleColor::Default => {
            if effective != default {
                Some(TerminalColor::Rgb(effective.r, effective.g, effective.b))
            } else {
                None
            }
        }
        StyleColor::Palette(n) => {
            let rgb = colors.palette[n as usize];
            let base = indexed_color(n);
            if rgb.r == base.r && rgb.g == base.g && rgb.b == base.b {
                Some(TerminalColor::Indexed(n))
            } else {
                Some(TerminalColor::Rgb(rgb.r, rgb.g, rgb.b))
            }
        }
        StyleColor::Rgb(rgb) => Some(TerminalColor::Rgb(rgb.r, rgb.g, rgb.b)),
    };
    style.fg = convert(raw_style.foreground, colors.foreground, foreground);
    style.bg = convert(raw_style.background, colors.background, background);
    let flags = raw_style.flags;
    style.bold = flags & raw::GHOSTTY_STYLE_FLAG_BOLD != 0;
    style.dim = flags & raw::GHOSTTY_STYLE_FLAG_FAINT != 0;
    style.italic = flags & raw::GHOSTTY_STYLE_FLAG_ITALIC != 0;
    style.underline = flags & raw::GHOSTTY_STYLE_UNDERLINE_MASK != 0;
    style.strikethrough = flags & raw::GHOSTTY_STYLE_FLAG_STRIKETHROUGH != 0;
    style.inverse = flags & raw::GHOSTTY_STYLE_FLAG_INVERSE != 0;
    style.hidden = flags & raw::GHOSTTY_STYLE_FLAG_INVISIBLE != 0;
    style
}

pub(super) fn grid_runs_from(
    cells: &[GridCell],
    colors: &Colors,
    foreground: Rgb,
    background: Rgb,
) -> Vec<GridRun> {
    let mut spans: Vec<GridRun> = Vec::new();
    let mut last_ascii = false;
    let mut cached_style: Option<(termlevel_ghostty_vt::Style, TerminalStyle)> = None;
    for cell in cells {
        if matches!(
            cell.wide,
            raw::GHOSTTY_CELL_WIDE_SPACER_TAIL | raw::GHOSTTY_CELL_WIDE_SPACER_HEAD
        ) {
            continue;
        }
        let style = match cached_style {
            Some((prev, converted)) if prev == cell.style => converted,
            _ => {
                let converted = convert_style(cell.style, colors, foreground, background);
                cached_style = Some((cell.style, converted));
                converted
            }
        };
        let col = cell.column as usize;
        let width = if cell.wide == raw::GHOSTTY_CELL_WIDE_WIDE {
            2
        } else {
            1
        };
        let text = if cell.text.is_empty() {
            " "
        } else {
            cell.text.as_str()
        };
        let is_ascii = text.is_ascii();
        if is_ascii
            && last_ascii
            && let Some(last) = spans.last_mut()
            && last.style == style
            && last.selected == cell.selected
            && last.hyperlink == cell.hyperlink
            && last.col + last.cells == col
        {
            last.text.push_str(text);
            last.cells += width;
        } else {
            spans.push(GridRun {
                col,
                selected: cell.selected,
                hyperlink: cell.hyperlink.clone(),
                cells: width,
                text: text.to_owned(),
                style,
            });
            last_ascii = is_ascii;
        }
    }
    if let Some(last) = spans.last_mut()
        && last.style == TerminalStyle::default()
        && !last.selected
        && last.hyperlink.is_none()
    {
        let trimmed = last.text.trim_end_matches(' ').len();
        last.cells -= last.text.len() - trimmed;
        last.text.truncate(trimmed);
        if trimmed == 0 {
            spans.pop();
        }
    }
    spans
}
