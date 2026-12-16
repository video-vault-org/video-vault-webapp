import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { PlainVideo } from '../lib/types';

// Keep whole grid rows mounted, with overscan for smooth scrolling and keyboard navigation.
const VideoGrid = function ({ items, children }: { items: PlainVideo[]; children: (video: PlainVideo, index: number) => ReactNode }) {
  const grid = useRef<HTMLElement>(null);
  const [windowing, setWindowing] = useState({ first: 0, last: 90, top: 0, bottom: 0 });
  const large = items.length > 90;
  useLayoutEffect(() => {
    const node = grid.current;
    if (!node || !large) return;
    let frame = 0;
    const measure = function () {
      const card = node.querySelector('.video-card');
      if (!card) return;
      const style = getComputedStyle(node);
      const columns = style.gridTemplateColumns.split(' ').length;
      const pitch = card.getBoundingClientRect().height + parseFloat(style.rowGap);
      if (!pitch) return;
      const rows = Math.ceil(items.length / columns);
      const offset = -node.getBoundingClientRect().top;
      const first = Math.max(0, Math.min(rows - 1, Math.floor(offset / pitch) - 3));
      const last = Math.min(rows, Math.max(first + 1, Math.ceil((offset + innerHeight) / pitch) + 3));
      const next = { first: first * columns, last: last * columns, top: first * pitch, bottom: (rows - last) * pitch };
      setWindowing((old) => (old.first === next.first && old.last === next.last && old.top === next.top && old.bottom === next.bottom ? old : next));
    };

    const schedule = function () {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };

    measure();
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    window.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame);
    };
  }, [items, large]);
  const start = large && windowing.first < items.length ? windowing.first : 0;
  return (
    <section ref={grid} className={'video-grid' + (large ? ' virtual-grid' : '')} style={large ? { paddingTop: windowing.top, paddingBottom: windowing.bottom } : undefined}>
      {items.slice(start, large ? Math.max(start + 1, windowing.last) : items.length).map((v, i) => children(v, start + i))}
    </section>
  );
};

export { VideoGrid };
