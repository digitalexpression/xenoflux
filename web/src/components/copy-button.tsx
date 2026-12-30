import { useState } from 'react';
import { Button } from './ui/button';

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<'copied' | 'failed' | null>(null);
  return <span className="inline-flex items-center gap-2">
    <Button onClick={() => navigator.clipboard.writeText(text).then(() => setDone('copied'), () => setDone('failed'))}>{label}</Button>
    <span role="status" className="hint">{done === 'copied' ? 'Copied' : done === 'failed' ? `Copy failed; the command is: ${text}` : ''}</span>
  </span>;
}
