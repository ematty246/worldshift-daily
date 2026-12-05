import { h, icon } from './dom';

export type PanelHeader = {
  readonly element: HTMLElement;
  readonly title: HTMLElement;
  readonly close: HTMLButtonElement;
};

/**
 * The one header every panel shares (Help, Resource legend and the centred modals): a title on the left and a
 * clearly visible close button on the right. The button always names the panel it closes.
 */
export function createPanelHeader(
  titleText: string,
  onClose: () => void,
  titleId?: string
): PanelHeader {
  const title = h('h2', {
    class: 'panel-title',
    text: titleText,
    attrs: titleId ? { id: titleId } : {},
  });
  const close = h(
    'button',
    {
      class: 'panel-close',
      attrs: {
        type: 'button',
        'aria-label': `Close ${titleText}`,
        title: 'Close (Esc)',
      },
    },
    [icon('close')]
  );
  close.addEventListener('click', onClose);
  const element = h('header', { class: 'panel-head' }, [title, close]);
  return { element, title, close };
}
