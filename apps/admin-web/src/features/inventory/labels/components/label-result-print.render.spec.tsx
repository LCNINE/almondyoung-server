/** @jest-environment jsdom */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { LabelActions, LabelResultView, useLabelResult } from './label-result';

const IMAGE = { widthMm: 30, heightMm: 10, copies: 2, png: 'iVBORw0KGgo=' };

function Harness() {
  const result = useLabelResult();

  return (
    <>
      <LabelResultView
        result={result}
        context="sku-30x10"
        nameOf={(ref) => ref}
      />
      <LabelActions
        result={result}
        onClose={() => {}}
        onPreview={() =>
          void result.load(async () => ({
            format: 'png',
            data: '',
            images: [IMAGE],
            labels: 2,
            skipped: [],
          }))
        }
        previewDisabled={false}
        previewPending={false}
      />
    </>
  );
}

afterEach(() => jest.restoreAllMocks());

it('releases the print button right after the print window opens, even without afterprint', async () => {
  const append = document.body.appendChild.bind(document.body);
  const print = jest.fn();

  jest
    .spyOn(document.body, 'appendChild')
    .mockImplementation(<T extends Node>(node: T): T => {
      const added = append(node);

      if (node instanceof HTMLIFrameElement && node.contentWindow)
        jest.spyOn(node.contentWindow, 'print').mockImplementation(print);

      return added;
    });
  render(<Harness />);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '미리보기' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '2장 인쇄' }));
  });

  expect(print).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/라벨 2장의 인쇄 창을 열었어요/)).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: '2장 인쇄' }) as HTMLButtonElement)
      .disabled
  ).toBe(false);
});
