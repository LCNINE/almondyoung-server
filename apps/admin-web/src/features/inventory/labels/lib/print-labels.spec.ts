/** @jest-environment jsdom */

import {
  PRINT_CANCELLED,
  PRINT_WINDOW_NOT_OPENED,
  printLabelImages,
} from './print-labels';

const IMAGE = { widthMm: 50, heightMm: 30, copies: 1, png: 'iVBORw0KGgo=' };

function onPrint(behave: (win: Window) => void) {
  const append = document.body.appendChild.bind(document.body);

  jest
    .spyOn(document.body, 'appendChild')
    .mockImplementation(<T extends Node>(node: T): T => {
      const added = append(node);

      if (node instanceof HTMLIFrameElement && node.contentWindow) {
        const win = node.contentWindow;

        jest.spyOn(win, 'print').mockImplementation(() => behave(win));
      }

      return added;
    });
}

afterEach(() => jest.restoreAllMocks());

it('finishes only after the print window closes', async () => {
  let closeWindow = () => {};

  onPrint((win) => {
    closeWindow = () => win.dispatchEvent(new Event('afterprint'));
  });

  let done = false;
  const printing = printLabelImages([IMAGE], {
    waitForAfterPrint: true,
    waitMs: 1000,
  }).then(() => {
    done = true;
  });

  await new Promise((r) => setTimeout(r, 50));
  expect(done).toBe(false);

  closeWindow();
  await printing;
  expect(done).toBe(true);
  expect(document.querySelector('iframe')).toBeNull();
});

it('fails when the print window never closes in time', async () => {
  onPrint(() => {});

  await expect(
    printLabelImages([IMAGE], { waitForAfterPrint: true, waitMs: 50 })
  ).rejects.toThrow(PRINT_WINDOW_NOT_OPENED);
  expect(document.querySelector('iframe')).toBeNull();
});

it('fails when print() throws', async () => {
  onPrint(() => {
    throw new Error('blocked');
  });

  await expect(
    printLabelImages([IMAGE], { waitForAfterPrint: true, waitMs: 1000 })
  ).rejects.toThrow(PRINT_WINDOW_NOT_OPENED);
});

it.each([[true], [false]])(
  'does not open the print window once cancelled while drawing (wait %s)',
  async (waitForAfterPrint) => {
    const printed = jest.fn();
    let cancelled = false;

    onPrint(printed);

    const printing = printLabelImages([IMAGE], {
      waitForAfterPrint,
      waitMs: 1000,
      isCancelled: () => cancelled,
    });

    cancelled = true;

    await expect(printing).rejects.toThrow(PRINT_CANCELLED);
    expect(printed).not.toHaveBeenCalled();
    expect(document.querySelector('iframe')).toBeNull();
  }
);

it('returns right after print() when not asked to wait', async () => {
  const printed = jest.fn();

  onPrint(printed);

  await printLabelImages([IMAGE]);

  expect(printed).toHaveBeenCalledTimes(1);
});
