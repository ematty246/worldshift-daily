import { RESOURCE_INFO, RESOURCE_TYPES } from '../../shared/resource-types';
import { h, resourceIcon } from './dom';

/** Explains resource glyphs, connector hardware, flow chevrons and port states. */
export function createResourceLegend(): HTMLElement {
  const resources = h(
    'ul',
    { class: 'legend-list' },
    RESOURCE_TYPES.map((type) => {
      const info = RESOURCE_INFO[type];
      return h('li', { class: 'legend-row' }, [
        resourceIcon(type),
        h('div', {}, [h('strong', { text: info.label }), h('span', { class: 'muted', text: info.connector })]),
      ]);
    }),
  );
  const states = h('ul', { class: 'legend-states' }, [
    h('li', {}, [h('span', { class: 'swatch ring-inactive', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'Grey ring — offline' })]),
    h('li', {}, [h('span', { class: 'swatch ring-available', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'Dashed spinning ring — available' })]),
    h('li', {}, [h('span', { class: 'swatch ring-connected', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'Solid glowing ring — linked' })]),
    h('li', {}, [h('span', { class: 'swatch ring-incompatible', attrs: { 'aria-hidden': 'true' } }), h('span', { text: 'Red ring with cross — blocked' })]),
  ]);
  const flows = h('p', {
    class: 'muted small',
    text: 'Dark chevrons on each port pad point outward for outputs, inward for inputs, and both ways for shared ports.',
  });
  return h('div', { class: 'legend' }, [
    h('h3', { text: 'Resources' }),
    resources,
    h('h3', { text: 'Port states' }),
    states,
    flows,
  ]);
}
