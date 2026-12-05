// @vitest-environment happy-dom
/**
 * The confirmation gate, driven for the first time.
 *
 * WHAT THIS CLOSES. Every write in this console that carries a `confirm` prop — the
 * forward-only referral stop, publishing and withdrawing a bench, the referral itself,
 * posting a fee schedule, filing a register correction, destroying a document, ending an
 * engagement — is gated by `components/ActionForm.tsx`. That gate was deliberately moved
 * out of `window.confirm` and into the page SO THAT it could be verified: a native dialog
 * is drawn by the browser rather than the document, is not in the DOM, and a headless
 * driver dismisses it rather than reading it.
 *
 * The move worked and the verification never arrived. `vitest.config.ts` set
 * `environment: 'node'` and there was no DOM library in `node_modules`, so nothing in the
 * suite could click it. The claim made when that shipped — that the write surface is now
 * reachable to verification — was true of a browser and untrue of the suite, which is the
 * same shape of gap the change set out to close. NEXT.md has carried it as T12 since.
 *
 * WHY EACH ASSERTION IS HERE. The component's own comments say what is load-bearing and
 * why, and this file asserts those sentences rather than the rendered markup in general:
 * `type="button"` until asked, the only submit living inside the panel, Return in a text
 * field not reaching the form, cancel leaving what was typed, and the panel closing after
 * a post so the same write cannot be recorded twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ActionForm } from '@/components/ActionForm';
import type { ActionState } from '@/app/(app)/actions';

let container: HTMLDivElement;
let root: Root;

/** React 19 wants this set, or it warns that the environment is not a test one. */
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

async function render(node: React.ReactElement): Promise<void> {
  await act(async () => { root.render(node); });
}

/** A click the way a person or a driver makes one: a real event, dispatched. */
async function click(el: Element | null): Promise<void> {
  expect(el, 'nothing to click').not.toBeNull();
  await act(async () => {
    (el as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function press(el: Element | null, key: string): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => { (el as HTMLElement).dispatchEvent(event); });
  return event;
}

const q = (sel: string) => container.querySelector(sel);

const CONFIRM = 'End this engagement? It cannot be reopened.';

function form(action: (p: ActionState | undefined, f: FormData) => Promise<ActionState>,
  opts: { confirm?: string } = {}) {
  return (
    <ActionForm action={action} submitLabel="End engagement" confirm={opts.confirm}>
      <input name="note" defaultValue="" />
      <textarea name="reason" defaultValue="" />
    </ActionForm>
  );
}

describe('a confirming form asks before it posts', () => {
  it('the trigger is not a submit button, which is the load-bearing half', async () => {
    /*
     * The component's comment: a `type="submit"` that merely refused to proceed would
     * post the form the moment anything — Return in a text field, a driver pressing the
     * button, a future `requestSubmit` — reached the form rather than the button.
     */
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action, { confirm: CONFIRM }));

    const trigger = q('button[data-confirm="closed"]') as HTMLButtonElement;
    expect(trigger, 'no trigger rendered').not.toBeNull();
    expect(trigger.type).toBe('button');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(q('button[type="submit"]'), 'a confirming form offered a submit before asking')
      .toBeNull();

    await click(trigger);
    expect(action, 'pressing the trigger posted the form').not.toHaveBeenCalled();
  });

  it('asks the question in the document, with the question as its name', async () => {
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action, { confirm: CONFIRM }));
    await click(q('button[data-confirm="closed"]'));

    const panel = q('[data-confirm="open"]') as HTMLElement;
    expect(panel, 'the question was not asked in the page').not.toBeNull();
    expect(panel.getAttribute('role')).toBe('alertdialog');

    // The accessible name is the question itself, so a screen reader is interrupted by
    // the question and not by the word "dialog".
    const labelled = panel.getAttribute('aria-labelledby');
    expect(labelled).toBeTruthy();
    expect(container.querySelector(`#${labelled}`)?.textContent).toBe(CONFIRM);
  });

  it('puts the only submit inside the panel, and focus on cancel', async () => {
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action, { confirm: CONFIRM }));
    await click(q('button[data-confirm="closed"]'));

    const submits = container.querySelectorAll('button[type="submit"]');
    expect(submits).toHaveLength(1);
    expect(submits[0]!.hasAttribute('data-confirm-accept')).toBe(true);
    expect(q('[data-confirm="open"]')!.contains(submits[0]!)).toBe(true);

    // The conservative answer is the one under Return when a destructive question opens.
    expect(document.activeElement?.hasAttribute('data-confirm-cancel')).toBe(true);
  });

  it('cancelling leaves what was typed', async () => {
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action, { confirm: CONFIRM }));
    const note = q('input[name="note"]') as HTMLInputElement;
    note.value = 'Family gave notice on the 3rd.';

    await click(q('button[data-confirm="closed"]'));
    await click(q('[data-confirm-cancel]'));

    expect(q('[data-confirm="open"]'), 'the question stayed open after cancel').toBeNull();
    expect((q('input[name="note"]') as HTMLInputElement).value)
      .toBe('Family gave notice on the 3rd.');
    expect(action).not.toHaveBeenCalled();
  });

  it('Escape cancels it too', async () => {
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action, { confirm: CONFIRM }));
    await click(q('button[data-confirm="closed"]'));
    await press(q('[data-confirm="open"]'), 'Escape');
    expect(q('[data-confirm="open"]')).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });
});

describe('answering yes posts it, once', () => {
  it('calls the action with what was typed', async () => {
    const seen: string[] = [];
    const action = vi.fn(async (_p: ActionState | undefined, data: FormData) => {
      seen.push(String(data.get('note')));
      return { ok: 'Engagement ended.' };
    });
    await render(form(action, { confirm: CONFIRM }));
    (q('input[name="note"]') as HTMLInputElement).value = 'Family gave notice.';

    await click(q('button[data-confirm="closed"]'));
    await click(q('[data-confirm-accept]'));

    expect(action, 'the panel\'s accept button did not post the form')
      .toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['Family gave notice.']);
  });

  it('closes the question afterwards, so the same write cannot be recorded twice', async () => {
    /*
     * The component's reason: left open, the panel would sit there after the save with
     * its accept button live again, which is an invitation to record the same write
     * twice — and on these forms the writes are referrals and register entries.
     */
    const action = vi.fn(async () => ({ ok: 'Engagement ended.' }));
    await render(form(action, { confirm: CONFIRM }));
    await click(q('button[data-confirm="closed"]'));
    await click(q('[data-confirm-accept]'));

    expect(q('[data-confirm="open"]'), 'the question stayed open after the post').toBeNull();
    expect(q('button[data-confirm="closed"]'), 'the trigger did not come back')
      .not.toBeNull();
    expect(container.textContent).toContain('Engagement ended.');
  });
});

describe('Return does not reach the form', () => {
  it('is prevented from a text input on a confirming form', async () => {
    /*
     * The keystroke that was already bypassing `window.confirm`: Return inside a text
     * field submits implicitly, without going near the button, so on a confirming form
     * it would post the write with the question unasked.
     */
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action, { confirm: CONFIRM }));
    const event = await press(q('input[name="note"]'), 'Enter');
    expect(event.defaultPrevented, 'Return was left to submit the form implicitly')
      .toBe(true);
    expect(action).not.toHaveBeenCalled();
  });

  it('is left alone in a textarea, where it means a new line', async () => {
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action, { confirm: CONFIRM }));
    const event = await press(q('textarea[name="reason"]'), 'Enter');
    expect(event.defaultPrevented, 'Return in a textarea should still type a newline')
      .toBe(false);
  });

  it('is left alone on a form with no confirmation', async () => {
    // The handler is attached only when there is a question to protect. A plain form
    // keeps the implicit submit every other form on the web has.
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action));
    const event = await press(q('input[name="note"]'), 'Enter');
    expect(event.defaultPrevented).toBe(false);
  });
});

describe('a form with no confirmation posts directly', () => {
  it('its button is a submit', async () => {
    const action = vi.fn(async () => ({ ok: 'done' }));
    await render(form(action));
    const button = q('button') as HTMLButtonElement;
    expect(button.type).toBe('submit');
    expect(button.hasAttribute('data-confirm')).toBe(false);
    expect(button.hasAttribute('aria-haspopup')).toBe(false);
  });
});
