'use client';

// AG LABS: drop a file anywhere on the element, or paste an image
// (Ctrl+V), instead of going through the attach menu. Used by the
// conversation (the whole thread accepts the drop) and by Tom's chat.
import { useEffect, useRef, useState, type RefObject } from 'react';
import { ImagePlus } from 'lucide-react';

export function useMediaDrop(
  ref: RefObject<HTMLElement | null>,
  onFile: (file: File, extra: number) => void,
  { disabled = false, parent = false }: { disabled?: boolean; parent?: boolean } = {}
): boolean {
  const [over, setOver] = useState(false);
  const onFileRef = useRef(onFile);
  useEffect(() => {
    onFileRef.current = onFile;
  });

  useEffect(() => {
    const el = parent ? ref.current?.parentElement : ref.current;
    if (!el) return;
    // dragenter/dragleave also fire on every child: count them.
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth += 1;
      if (!disabled) setOver(true);
    };
    const move = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      // Always handled: otherwise the browser leaves the CRM to open the file.
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = e.dataTransfer?.files;
      if (!disabled && files?.length) onFileRef.current(files[0], files.length - 1);
    };
    const paste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files;
      // Copying cells from Excel carries text and a picture: keep the text.
      if (disabled || !files?.length || e.clipboardData?.getData('text/plain')) return;
      e.preventDefault();
      onFileRef.current(files[0], files.length - 1);
    };
    el.addEventListener('dragenter', enter);
    el.addEventListener('dragover', move);
    el.addEventListener('dragleave', leave);
    el.addEventListener('drop', drop);
    el.addEventListener('paste', paste);
    return () => {
      el.removeEventListener('dragenter', enter);
      el.removeEventListener('dragover', move);
      el.removeEventListener('dragleave', leave);
      el.removeEventListener('drop', drop);
      el.removeEventListener('paste', paste);
    };
  }, [ref, disabled, parent]);

  return over && !disabled;
}

export function DropHint({ text }: { text: string }) {
  return (
    <div className="border-primary bg-background/90 text-primary pointer-events-none absolute inset-0 z-20 flex items-center justify-center gap-2 rounded-xl border-2 border-dashed text-sm font-medium">
      <ImagePlus className="size-4" /> {text}
    </div>
  );
}

const DOCUMENT =
  /^(application\/pdf|application\/msword|application\/vnd\.(ms-excel|ms-powerpoint|openxmlformats-officedocument\..+)|text\/plain)$/;

/** How WhatsApp sends the file, or null when it can't. */
export function droppedKind(file: { type: string }): 'image' | 'video' | 'document' | 'audio' | null {
  if (/^image\/(png|jpeg|webp)$/.test(file.type)) return 'image';
  if (/^video\/(mp4|3gpp)$/.test(file.type)) return 'video';
  if (/^audio\/(ogg|mpeg|mp4|aac|amr)$/.test(file.type)) return 'audio';
  return DOCUMENT.test(file.type) ? 'document' : null;
}
