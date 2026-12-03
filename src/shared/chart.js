/**
 * FocusTube v2.0 — Pure-SVG 7-Day Activity Bar Chart Renderer
 *
 * Shared between popup.js (compact) and options.js (expanded with hover tooltips).
 * Zero external dependencies; DOM-safe SVG element creation.
 */

import { formatMinutes } from './logic.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

/**
 * Render a 7-day SVG bar chart into `container`.
 *
 * @param {HTMLElement} container
 * @param {Array<{ dateKey: string, shortDay: string, labelDate: string, blocked: number, savedMinutes: number, isToday: boolean }>} series
 * @param {{
 *   compact?: boolean,
 *   onBarHover?: (item: any, targetEl: SVGElement, index: number) => void,
 *   onBarLeave?: () => void
 * }} [options]
 */
export function renderWeeklyBarChart(container, series, options = {}) {
  if (!container) return;

  const compact = Boolean(options.compact);
  const width = compact ? 286 : 460;
  const height = compact ? 46 : 148;
  const padLeft = compact ? 0 : 28;
  const padRight = compact ? 0 : 8;
  const padTop = compact ? 2 : 12;
  const padBottom = compact ? 14 : 24;

  const plotWidth = width - padLeft - padRight;
  const plotHeight = height - padTop - padBottom;
  const baselineY = padTop + plotHeight;

  const maxBlocked = Math.max(1, ...series.map((d) => d.blocked));
  const yCeiling = compact ? maxBlocked : Math.max(4, Math.ceil(maxBlocked / 2) * 2);

  const svg = createSvgEl('svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: compact ? 'chart-svg chart-svg-compact' : 'chart-svg chart-svg-expanded',
    role: 'img',
    'aria-label': '7-day Shorts intercepted bar chart',
  });

  // Gridlines & Y-axis labels in expanded mode
  if (!compact) {
    const ticks = [0, Math.round(yCeiling / 2), yCeiling];
    for (const tickVal of ticks) {
      const y = baselineY - (tickVal / yCeiling) * plotHeight;
      svg.appendChild(
        createSvgEl('line', {
          x1: padLeft,
          x2: width - padRight,
          y1: y.toFixed(1),
          y2: y.toFixed(1),
          stroke: 'var(--border)',
          'stroke-width': 1,
          'stroke-dasharray': tickVal === 0 ? '' : '2 3',
        })
      );

      const label = createSvgEl('text', {
        x: padLeft - 6,
        y: (y + 3.5).toFixed(1),
        'text-anchor': 'end',
        'font-size': 10,
        fill: 'var(--text-tertiary)',
      });
      label.textContent = String(tickVal);
      svg.appendChild(label);
    }
  } else {
    svg.appendChild(
      createSvgEl('line', {
        x1: 0,
        x2: width,
        y1: baselineY,
        y2: baselineY,
        stroke: 'var(--border)',
        'stroke-width': 1,
      })
    );
  }

  const slotWidth = plotWidth / series.length;
  const barWidth = compact ? Math.min(22, slotWidth * 0.56) : Math.min(34, slotWidth * 0.54);

  series.forEach((item, index) => {
    const cx = padLeft + index * slotWidth + slotWidth / 2;
    const x = cx - barWidth / 2;
    const scaledHeight =
      item.blocked > 0
        ? Math.max(compact ? 4 : 6, Math.round((item.blocked / yCeiling) * plotHeight))
        : compact
          ? 3
          : 4;
    const y = baselineY - scaledHeight;

    const group = createSvgEl('g', {
      class: 'chart-bar-group',
      tabindex: '0',
      'aria-label': `${item.labelDate}: ${item.blocked} intercepted, ${formatMinutes(item.savedMinutes)} saved`,
    });

    // Hover column highlight & full-height hit area
    const hitRect = createSvgEl('rect', {
      x: (padLeft + index * slotWidth + 2).toFixed(1),
      y: padTop,
      width: Math.max(4, slotWidth - 4).toFixed(1),
      height: plotHeight,
      rx: 6,
      fill: 'transparent',
      class: 'chart-hit',
    });
    group.appendChild(hitRect);

    // Actual bar
    const barFill =
      item.blocked === 0
        ? 'var(--bar-empty)'
        : item.isToday
          ? 'var(--bar-fill)'
          : 'var(--bar-fill-muted)';

    const barRect = createSvgEl('rect', {
      x: x.toFixed(1),
      y: y.toFixed(1),
      width: barWidth.toFixed(1),
      height: scaledHeight.toFixed(1),
      rx: compact ? 3 : 4,
      fill: barFill,
      class: 'chart-bar',
    });

    const titleEl = createSvgEl('title');
    titleEl.textContent = `${item.labelDate} (${item.dateKey}): ${item.blocked} intercepted · ${formatMinutes(item.savedMinutes)} saved`;
    group.appendChild(titleEl);
    group.appendChild(barRect);

    // X-axis label
    const xLabel = createSvgEl('text', {
      x: cx.toFixed(1),
      y: height - (compact ? 1 : 5),
      'text-anchor': 'middle',
      'font-size': compact ? 9.5 : 10.5,
      'font-weight': item.isToday ? 600 : 500,
      fill: item.isToday ? 'var(--text-primary)' : 'var(--text-tertiary)',
    });
    xLabel.textContent = compact ? item.shortDay.slice(0, item.isToday ? 3 : 1) : item.shortDay;
    group.appendChild(xLabel);

    const handleEnter = () => {
      if (!compact) hitRect.setAttribute('fill', 'var(--bg-subtle)');
      if (typeof options.onBarHover === 'function') {
        options.onBarHover(item, barRect, index);
      }
    };

    const handleLeave = () => {
      if (!compact) hitRect.setAttribute('fill', 'transparent');
      if (typeof options.onBarLeave === 'function') {
        options.onBarLeave();
      }
    };

    group.addEventListener('mouseenter', handleEnter);
    group.addEventListener('mouseleave', handleLeave);
    group.addEventListener('focus', handleEnter);
    group.addEventListener('blur', handleLeave);

    svg.appendChild(group);
  });

  container.replaceChildren(svg);
}
