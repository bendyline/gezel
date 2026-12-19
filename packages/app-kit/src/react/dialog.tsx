import { type ReactNode, type RefObject, useEffect, useId, useRef } from 'react';

/**
 * What one of the kit's dialogs needs from whatever draws it. An app passes a
 * `renderDialog` that takes these to use its own dialog, with its focus and
 * Escape handling. It is called, not mounted, so an inline function does not
 * remount the dialog.
 */
export interface KitDialogProps {
  readonly title: string;
  readonly onClose: () => void;
  /** Focus this when the dialog opens. */
  readonly initialFocusRef: RefObject<HTMLInputElement | null>;
  readonly footer: ReactNode;
  readonly children: ReactNode;
}

/** Every occurrence of an already-lowercased `query` in `text`, marked. */
export function highlighted(text: string, query: string): ReactNode {
  if (!query) return text;
  const haystack = text.toLowerCase();
  const parts: ReactNode[] = [];
  let last = 0;
  for (let at = haystack.indexOf(query); at >= 0; at = haystack.indexOf(query, at + query.length)) {
    if (at > last) parts.push(text.slice(last, at));
    parts.push(<mark key={at}>{text.slice(at, at + query.length)}</mark>);
    last = at + query.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts.length ? parts : text;
}

/** `renderDialog` is a render prop, called as a function: the default renders a component. */
export function renderNativeDialog(props: KitDialogProps): ReactNode {
  return <NativeDialog {...props} />;
}

/** A modal `<dialog>`, for apps that bring no dialog of their own. */
export function NativeDialog({
  title,
  onClose,
  initialFocusRef,
  footer,
  children,
}: KitDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    initialFocusRef.current?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === 'function') dialog.close();
    };
  }, [initialFocusRef]);
  return (
    <dialog
      ref={ref}
      className="gk-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Escape: close through the owner, so its state says the dialog is gone.
        event.preventDefault();
        close.current();
      }}
    >
      <h2 id={titleId} className="gk-dialog-title">
        {title}
      </h2>
      <div className="gk-dialog-body">{children}</div>
      <div className="gk-dialog-footer">{footer}</div>
    </dialog>
  );
}
