import { Loader2Icon } from 'lucide-react';
import type { MouseEvent } from 'react';
import { Toaster as Sonner, type ToasterProps, toast } from 'sonner';
import { InkGlyph } from '@/components/ink/InkGlyph';
import { useTheme } from '@/lib/theme';

// Dismiss the clicked toast without interfering with text selection or inner buttons.
function handleToastClick(event: MouseEvent<HTMLDivElement>): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest('button, a')) return;
  if (window.getSelection()?.toString()) return;

  const toastEl = target.closest<HTMLElement>('[data-sonner-toast]');
  if (!toastEl || toastEl.dataset.removed === 'true') return;

  const list = toastEl.closest('[data-sonner-toaster]');
  const activeEls = list
    ? Array.from(
        list.querySelectorAll<HTMLElement>('[data-sonner-toast]:not([data-removed="true"])'),
      )
    : [];
  const idx = activeEls.indexOf(toastEl);
  // Sonner stores toasts oldest-first in getToasts(), while the toaster renders newest-first.
  const activeToasts = [...toast.getToasts()].reverse();
  const targetToast = idx >= 0 ? activeToasts[idx] : undefined;
  toast.dismiss(targetToast?.id);
}

// Quiet toasts: a white card lifted by a soft shadow, no border. The status dot carries the tone;
// an error also tints its title. Click anywhere on a toast to dismiss (swipe-drag is disabled).
const Toaster = ({ ...props }: ToasterProps) => {
  const { resolved } = useTheme();

  return (
    <div className="contents" onClick={handleToastClick}>
      <Sonner
        theme={resolved}
        className="toaster group"
        swipeDirections={[]}
        icons={{
          success: <InkGlyph state="ok" size={13} />,
          info: <InkGlyph state="pending" size={13} />,
          warning: <InkGlyph state="warn" size={13} />,
          error: <InkGlyph state="failed" size={13} />,
          loading: <Loader2Icon className="size-4 animate-spin text-ink-3" />,
        }}
        toastOptions={{
          classNames: {
            toast: 'cursor-pointer font-sans !rounded-xl !border-0 !shadow-md',
            title: 'font-medium',
            description: '!text-ink-2',
            error: '[&_[data-title]]:text-destructive',
          },
        }}
        style={
          {
            '--normal-bg': 'var(--popover)',
            '--normal-text': 'var(--popover-foreground)',
            '--normal-border': 'transparent',
            '--border-radius': 'var(--radius-xl)',
          } as React.CSSProperties
        }
        {...props}
      />
    </div>
  );
};

export { Toaster };
