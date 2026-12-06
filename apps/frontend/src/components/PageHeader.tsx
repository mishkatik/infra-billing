import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePageChrome } from '@/layout/pageChrome';
import { cn } from '@/lib/utils';

interface PageHeaderProps {
  title: string;
  /** Centre of the header bar: the page's segmented filter, if it has one. */
  controls?: ReactNode;
  /** Right side of the header bar: ghost actions, then at most one solid primary button. */
  actions?: ReactNode;
}

/**
 * Pages declare their header here; it renders into the shell's header bar (breadcrumb title,
 * controls, actions). The visible page has no big title of its own, so an sr-only h1 keeps the
 * heading outline intact.
 */
export function PageHeader({ title, controls, actions }: PageHeaderProps) {
  const slots = usePageChrome();
  const anim = slots.animate ? 'page-chrome-enter' : undefined;
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      {slots.title &&
        createPortal(
          <span className={cn('truncate text-foreground', anim)}>{title}</span>,
          slots.title,
        )}
      {controls != null &&
        slots.controls &&
        createPortal(
          <div className={cn('flex items-center', anim)}>{controls}</div>,
          slots.controls,
        )}
      {actions != null &&
        slots.actions &&
        createPortal(
          <div className={cn('flex items-center gap-1.5', anim)}>{actions}</div>,
          slots.actions,
        )}
    </>
  );
}
