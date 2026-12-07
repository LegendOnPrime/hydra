import { useCallback, useEffect, useRef, useState } from 'react';
import { useHydra } from '../store.js';
import { send } from '../ws.js';
import { findAgentId, HELP_TEXT, parseCommand } from '../commands.js';

/**
 * Deterministic command bar.
 *
 * The input is parsed by fixed grammar, never sent anywhere to be interpreted,
 * and never becomes a shell command — the only thing that leaves the browser
 * is a structured `spawn` request the server independently re-validates.
 */
export function CommandBar() {
  const [value, setValue] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectAgent = useHydra((state) => state.selectAgent);
  const setLayoutMode = useHydra((state) => state.setLayoutMode);
  const relayout = useHydra((state) => state.relayout);
  const dismissError = useHydra((state) => state.dismissError);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const run = useCallback(() => {
    const parsed = parseCommand(value);
    if (parsed === null) return;

    if (parsed.kind === 'error') {
      setFeedback({ text: parsed.message, error: true });
      return;
    }

    switch (parsed.kind) {
      case 'help':
        setFeedback({ text: HELP_TEXT, error: false });
        break;

      case 'clear':
        dismissError();
        setFeedback(null);
        break;

      case 'relayout':
        relayout({ force: true });
        setFeedback({ text: 'Layout re-run.', error: false });
        break;

      case 'layout':
        setLayoutMode(parsed.mode);
        setFeedback({ text: `Layout → ${parsed.mode}`, error: false });
        break;

      case 'mode':
        if (!send({ t: 'setMode', mode: parsed.mode })) {
          setFeedback({ text: 'Not connected to the Hydra server.', error: true });
        } else {
          setFeedback({ text: `Switching to ${parsed.mode}…`, error: false });
        }
        break;

      case 'select': {
        const agents = Object.values(useHydra.getState().agents);
        const id = findAgentId(parsed.query, agents);
        if (id === null) {
          setFeedback({ text: `No agent matching ${JSON.stringify(parsed.query)}.`, error: true });
        } else {
          selectAgent(id);
          setFeedback({ text: `Selected ${id}`, error: false });
        }
        break;
      }

      case 'spawn':
        if (!send({ t: 'spawn', request: parsed.request })) {
          setFeedback({ text: 'Not connected to the Hydra server.', error: true });
        } else {
          setFeedback({ text: `Spawn requested: ${parsed.request.name}`, error: false });
        }
        break;
    }
    setValue('');
  }, [value, dismissError, relayout, selectAgent, setLayoutMode]);

  return (
    <div className="command-bar">
      <input
        ref={inputRef}
        value={value}
        spellCheck={false}
        autoComplete="off"
        placeholder='Command…  try "help"   (Ctrl+K)'
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') run();
          if (event.key === 'Escape') {
            setValue('');
            setFeedback(null);
            event.currentTarget.blur();
          }
        }}
      />
      {feedback !== null && (
        <span
          className={`hint${feedback.error ? ' err' : ''}`}
          style={{ whiteSpace: 'pre', maxHeight: 96, overflow: 'auto' }}
        >
          {feedback.text}
        </span>
      )}
    </div>
  );
}
