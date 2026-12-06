import type { IslandArchetype } from '../../shared/world-types';
import type { ResourceType } from '../../shared/resource-types';
import { RESOURCE_INFO } from '../../shared/resource-types';
import { glyphSvgPath } from '../resources/ResourceGlyphs';

type Child = Node | string | null | undefined | false;

type Props = {
  class?: string;
  text?: string;
  attrs?: Record<string, string>;
};

/** Tiny typed element factory – no framework, no casts. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.class) element.className = props.class;
  if (props.text !== undefined) element.textContent = props.text;
  if (props.attrs) for (const [key, value] of Object.entries(props.attrs)) element.setAttribute(key, value);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child);
  }
  return element;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(viewBox: string, inner: string, className = 'icon'): SVGSVGElement {
  const element = document.createElementNS(SVG_NS, 'svg');
  element.setAttribute('viewBox', viewBox);
  element.setAttribute('aria-hidden', 'true');
  element.setAttribute('focusable', 'false');
  element.setAttribute('class', className);
  // Only trusted, compile-time constant markup is passed here.
  element.innerHTML = inner;
  return element;
}

const ICONS = {
  settings:
    '<path d="M12 8.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.5l1.6 2.6 3-.6.7 3 2.7 1.4-1.2 2.8 1.2 2.8-2.7 1.4-.7 3-3-.6L12 21.5l-1.6-2.6-3 .6-.7-3-2.7-1.4 1.2-2.8-1.2-2.8 2.7-1.4.7-3 3 .6Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
  reset:
    '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M4 3.8v4.6h4.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  legend:
    '<rect x="3.5" y="4" width="5" height="5" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="3.5" y="13" width="5" height="5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M11.5 6.5h9M11.5 15.5h9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  help: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9.4 9.3a2.7 2.7 0 1 1 3.9 2.4c-.8.4-1.3 1-1.3 1.9v.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="17.2" r="1.1" fill="currentColor"/>',
  lightbulb: '<path d="M9 18h6M10 21h4M8.2 14.8a6 6 0 1 1 7.6 0c-.9.7-1.3 1.5-1.5 2.2h-4.6c-.2-.7-.6-1.5-1.5-2.2Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 2v1.5M4.9 4.9 6 6M2 12h1.5M20.5 12H22M18 6l1.1-1.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  close: '<path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  focus:
    '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/>',
  move: '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  rotate:
    '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M20 3.8v4.6h-4.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  chevron: '<path d="M7 10l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  rotateCcw:
    '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M4 3.8v4.6h4.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  undo: '<path d="M9 5.5L4.5 10 9 14.5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 10h9a5 5 0 0 1 0 10h-3" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  puzzle:
    '<rect x="4" y="4" width="6.5" height="6.5" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M13.8 17.2h5.8M17.2 14.2l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  arrow: '<path d="M12 19V6M6.5 11.5L12 6l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>',
  info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7.9" r="1.2" fill="currentColor"/>',
  mountain:
    '<path d="M3.2 19.6 9.6 9l3.4 5.4 2.2-3.2 5.6 8.4Z" fill="currentColor"/><path d="M9.6 9V3.6l4.6 1.8-4.6 1.8" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/>',
  route:
    '<path d="M17 2.8a4 4 0 0 1 4 4c0 3.1-4 6.8-4 6.8s-4-3.7-4-6.8a4 4 0 0 1 4-4Z" fill="currentColor"/><circle cx="17" cy="6.8" r="1.5" fill="#101a26"/><path d="M3.5 20.2l3.7-5.2 3.1 2.4 3.4-4.4" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/><circle cx="3.6" cy="20.2" r="1.3" fill="currentColor"/>',
  today: '<circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  archive: '<rect x="3.5" y="5" width="17" height="15" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 10h17M8 3v4M16 3v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  practice: '<rect x="4" y="4" width="16" height="16" rx="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="9" r="1.3" fill="currentColor"/><circle cx="15" cy="15" r="1.3" fill="currentColor"/><circle cx="15" cy="9" r="1.3" fill="currentColor"/><circle cx="9" cy="15" r="1.3" fill="currentColor"/>',
  replay: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M10 8.4v7.2l6-3.6Z" fill="currentColor"/>',
  gamepad: '<path d="M7.5 7h9a4.5 4.5 0 0 1 4.4 3.6l.8 4a2.6 2.6 0 0 1-4.5 2.2L15 15.4H9l-2.2 1.4a2.6 2.6 0 0 1-4.5-2.2l.8-4A4.5 4.5 0 0 1 7.5 7Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8 9.6v3M6.5 11.1h3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="15.6" cy="10.4" r="1" fill="currentColor"/><circle cx="17.7" cy="12.4" r="1" fill="currentColor"/>',
  history:
    '<rect x="3.5" y="4.5" width="17" height="16" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3.5 9.5h17M8 2.8v3.4M16 2.8v3.4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="12" cy="15" r="3.3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M12 13.2v1.9l1.3.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  back: '<path d="M19 12H5M11 6l-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  flame:
    '<path d="M12 3.2c.6 3 3.9 4.6 3.9 8.7a4 4 0 0 1-7.9.9c-.2-1.5.4-2.7 1.3-3.6.1 1.2.7 1.9 1.4 2.1-.4-3.1.4-5.8 1.3-8.1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 20.8a2.4 2.4 0 0 1-2.4-2.4c0-1.3 1.2-2 2.4-3.2 1.2 1.2 2.4 1.9 2.4 3.2a2.4 2.4 0 0 1-2.4 2.4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  crown:
    '<path d="M4 8.5l3.6 3.4L12 5.5l4.4 6.4L20 8.5l-1.7 9.2H5.7Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M6 20.2h12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  sprout:
    '<path d="M12 20.5v-8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 12.5c0-3.3-2.4-5.4-6.3-5.4 0 3.6 2.3 5.6 6.3 5.4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M12 14.5c0-2.8 2-4.7 5.8-4.7 0 3.1-1.9 4.9-5.8 4.7Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  target:
    '<circle cx="12" cy="12" r="8.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  globe:
    '<circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M3.8 12h16.4M12 3.6c2.4 2.3 3.6 5.1 3.6 8.4s-1.2 6.1-3.6 8.4c-2.4-2.3-3.6-5.1-3.6-8.4s1.2-6.1 3.6-8.4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  star:
    '<path d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  lock:
    '<rect x="5.5" y="10.5" width="13" height="9.5" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  share:
    '<circle cx="17.5" cy="5.8" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6.5" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><circle cx="17.5" cy="18.2" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.8 10.8l6.4-3.7M8.8 13.2l6.4 3.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  copy:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M15.5 8.5V6.7a2.2 2.2 0 0 0-2.2-2.2H6.7a2.2 2.2 0 0 0-2.2 2.2v6.6a2.2 2.2 0 0 0 2.2 2.2h1.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  check:
    '<path d="M5 12.8l4.4 4.4L19 7.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  trophy:
    '<path d="M8 4.5h8v5.2a4 4 0 0 1-8 0Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8 6.5H5.3c0 3 1.2 4.4 3.1 4.7M16 6.5h2.7c0 3-1.2 4.4-3.1 4.7M12 13.7V17M8.6 19.5h6.8M9.6 17h4.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  cloudCheck:
    '<path d="M7.2 18.5h9.6a4.2 4.2 0 0 0 .6-8.36A5.6 5.6 0 0 0 6.6 9.4 4.6 4.6 0 0 0 7.2 18.5Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9.4 13.6l1.9 1.9 3.5-3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  cloudSync:
    '<path d="M7.2 18.5h9.6a4.2 4.2 0 0 0 .6-8.36A5.6 5.6 0 0 0 6.6 9.4 4.6 4.6 0 0 0 7.2 18.5Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 11.2v4.6M9.9 13.7 12 15.8l2.1-2.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  cloudAlert:
    '<path d="M7.2 18.5h9.6a4.2 4.2 0 0 0 .6-8.36A5.6 5.6 0 0 0 6.6 9.4 4.6 4.6 0 0 0 7.2 18.5Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M12 11v3.2" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><circle cx="12" cy="16.3" r="1.05" fill="currentColor"/>',
  person:
    '<circle cx="12" cy="8.6" r="3.9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4.6 20.2c.9-3.6 3.9-5.7 7.4-5.7s6.5 2.1 7.4 5.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  shield:
    '<path d="M12 3.2l7 2.6v5.6c0 4.4-2.9 7.9-7 9.4-4.1-1.5-7-5-7-9.4V5.8Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M8.8 12.1l2.2 2.2 4.2-4.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  medal: '<circle cx="12" cy="14.5" r="5.5" fill="currentColor"/><path d="M8.5 3l3.5 6.2M15.5 3L12 9.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGSVGElement {
  return svg('0 0 24 24', ICONS[name]);
}

const ARCHETYPE_ICONS: Readonly<Record<IslandArchetype, string>> = {
  residential:
    '<path d="M4 11.5L12 5l8 6.5V20H4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M10 20v-5h4v5" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  power:
    '<path d="M12 21V10" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M12 10l-6.5-3.5M12 10l6-4M12 10l.5 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="10" r="1.6" fill="currentColor"/>',
  water: `<path d="${glyphSvgPath('water')}" fill="currentColor"/>`,
  farm: `<path d="${glyphSvgPath('food')}" fill="currentColor"/>`,
  factory:
    '<path d="M3.5 20V11l5 3V11l5 3V7h3v-3h2.5v16Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  forest:
    '<path d="M12 3l5.5 8h-3l4 6H5.5l4-6h-3Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 17v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
};

export function archetypeIcon(archetype: IslandArchetype): SVGSVGElement {
  return svg('0 0 24 24', ARCHETYPE_ICONS[archetype], 'icon icon-archetype');
}

/** Resource glyph identical to the one engraved on the 3D port beacons. */
export function resourceIcon(resource: ResourceType): SVGSVGElement {
  const element = svg(
    '0 0 24 24',
    `<path d="${glyphSvgPath(resource)}" fill="currentColor" fill-rule="evenodd"/>`,
    'icon icon-resource',
  );
  element.style.color = RESOURCE_INFO[resource].cssColor;
  return element;
}

export function flowLabel(flow: 'input' | 'output' | 'bidirectional'): string {
  return flow === 'input' ? 'In' : flow === 'output' ? 'Out' : 'Both';
}

export function flowArrow(flow: 'input' | 'output' | 'bidirectional'): string {
  return flow === 'input' ? '↘' : flow === 'output' ? '↗' : '⇄';
}
