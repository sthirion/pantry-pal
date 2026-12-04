import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ScanResult } from '../services/barcodeDetection.types';
import {
  applyScan,
  lookupScan,
  ScanError,
  type ScanOutcome,
} from '../services/scanOutcome';
import { BarcodeScanner } from './BarcodeScanner';
import { ScanNamePrompt } from './ScanNamePrompt';

interface Props {
  /** The list that is open, or `null` when none is. Read again at every scan. */
  readonly listId: string | null;
  readonly onClose: () => void;
}

interface Message {
  readonly id: number;
  readonly kind: 'status' | 'error';
  readonly text: string;
}

/** The scanner in repeat mode: each scan adds, crosses off or restores an item, saves a name, or asks to name a new product. */
export function ScanSession({ listId, onClose }: Props) {
  const { t } = useTranslation();
  const [message, setMessage] = useState<Message | null>(null);
  const [promptBarcode, setPromptBarcode] = useState<string | null>(null);
  // The prompt is read synchronously by queued scans, so it lives in a ref as well as in state.
  const [promptError, setPromptError] = useState<string | null>(null);
  const promptRef = useRef<string | null>(null);
  const listIdRef = useRef(listId);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const counter = useRef(0);

  useEffect(() => {
    listIdRef.current = listId;
  }, [listId]);

  const show = (kind: Message['kind'], text: string) => {
    counter.current += 1;
    setMessage({ id: counter.current, kind, text });
  };

  const showOutcome = (outcome: ScanOutcome) => {
    show(
      'status',
      t(`scanner.outcome.${outcome.kind}`, {
        name: outcome.name,
        list: 'listName' in outcome ? outcome.listName : '',
      }),
    );
  };

  const showFailure = (error: unknown) => {
    const code = error instanceof ScanError ? error.code : 'saveFailed';
    show('error', t(`scanner.failure.${code}`));
  };

  const handle = async (result: ScanResult) => {
    if (promptRef.current !== null) {
      show('status', t('scanner.promptOpen'));
      return;
    }
    try {
      const found = await lookupScan(result.value);
      if (found.name === null) {
        promptRef.current = found.barcode;
        setPromptBarcode(found.barcode);
        setMessage(null);
        return;
      }
      showOutcome(
        await applyScan({
          barcode: found.barcode,
          name: found.name,
          listId: listIdRef.current,
          pair: false,
        }),
      );
    } catch (error) {
      showFailure(error);
    }
  };

  const closePrompt = () => {
    promptRef.current = null;
    setPromptBarcode(null);
    setPromptError(null);
  };

  const savePrompt = async (name: string) => {
    const barcode = promptRef.current;
    if (barcode === null) return;
    setPromptError(null);
    try {
      const outcome = await applyScan({
        barcode,
        name,
        listId: listIdRef.current,
        pair: true,
      });
      closePrompt();
      showOutcome(outcome);
    } catch (error) {
      // The prompt stays open with the typed name, so a failed save costs the user nothing.
      const code = error instanceof ScanError ? error.code : 'saveFailed';
      setPromptError(t(`scanner.failure.${code}`));
    }
  };

  return (
    <BarcodeScanner
      mode="continuous"
      onClose={onClose}
      onResult={(result) => {
        // Scans are handled one after another, in the order they were read.
        queue.current = queue.current.then(() => handle(result));
      }}
    >
      <p role="status" data-testid="scan-outcome">
        {message?.kind === 'status' && (
          <span key={message.id}>{message.text}</span>
        )}
      </p>
      {message?.kind === 'error' && (
        <p
          key={message.id}
          role="alert"
          className="error-text"
          data-testid="scan-failure"
        >
          {message.text}
        </p>
      )}
      {promptBarcode !== null && (
        <ScanNamePrompt
          barcode={promptBarcode}
          error={promptError ?? undefined}
          onSave={(name) => void savePrompt(name)}
          onCancel={closePrompt}
        />
      )}
    </BarcodeScanner>
  );
}
