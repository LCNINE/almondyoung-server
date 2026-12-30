import { useState } from 'react';
import { useScanEmit } from '../core/hardware/scan/useScanner';

export function ReturnScanInput({ placeholder }: { placeholder: string }) {
  const emit = useScanEmit();
  const [text, setText] = useState('');

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const code = text.trim();
        setText('');

        if (code) {
          emit({ code, source: 'hid', at: Date.now() });
        }
      }}
    >
      <input
        className="ret-scan"
        aria-label="바코드"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
    </form>
  );
}
