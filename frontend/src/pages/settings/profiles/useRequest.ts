import { useRef, useState } from 'react';

import { profileErrorMessage } from './managedProfile';

/** One request at a time, with its failure as a message. */
export function useRequest() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // `busy` is only true from the next render on: this also stops a second call before it
  const running = useRef(false);
  const run = async (request: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setError('');
    setBusy(true);
    try {
      await request();
    } catch (requestError) {
      setError(profileErrorMessage(requestError));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}
