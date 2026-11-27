export const reservationsPath = '/mylibrary/seat/reservations';

function button(root: ParentNode, selector: string, label: string) {
  return Array.from(root.querySelectorAll<HTMLButtonElement>(selector))
    .find(element => element.textContent?.trim() === label && !element.disabled);
}

export function currentSeat(root: Element) {
  const panels = root.querySelectorAll('mat-accordion > mat-expansion-panel');
  if (panels.length !== 1) return;
  const panel = panels[0]!;
  const actions = panel.querySelector('mat-action-row');
  if (!actions || !button(actions, 'button[color="accent"]', '반납')) return;

  const name = panel.querySelector('mat-panel-title .ikc-titleStatement')?.textContent
    ?.replace(/\s+/g, ' ').trim();
  const reservedAt = panel.querySelector('mat-panel-description li:first-child > span')
    ?.textContent?.trim();
  const renewal = Array.from(panel.querySelectorAll('.ikc-panel-content li'))
    .find(element => element.querySelector('label')?.textContent?.trim() === '연장');
  const count = renewal?.querySelector('span')?.textContent?.trim();
  if (!name || !reservedAt || !count) return;
  const remaining = /^(\d+)\s*\/\s*(\d+)$/.exec(count);
  if (!remaining || Number(remaining[1]) >= Number(remaining[2])) return;

  return {
    key: JSON.stringify([name, reservedAt, count]),
    renew: button(actions, 'button[color="primary"]', '연장'),
  };
}

export function renewalConfirmation(dialog: Element | null) {
  if (dialog?.querySelector('[md-dialog-title]')?.textContent?.trim() !== '연장 확인' ||
      dialog.querySelector('[mat-dialog-content]')?.textContent?.trim() !==
        '연장하시겠습니까?') return;
  return button(dialog, '[md-dialog-actions] button[color="primary"]', '확인');
}
