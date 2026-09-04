import { useEffect } from 'react';
import env from '@/config/env';

/** Sets the browser tab title, suffixed with the app name. */
export function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · ${env.APP_NAME}` : env.APP_NAME;
  }, [title]);
}

export default useDocumentTitle;
