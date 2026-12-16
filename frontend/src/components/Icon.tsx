const paths = {
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6',
  filters: 'M3 6h4m4 0h10M3 18h10m4 0h4M7 3v6m10 6v6',
  sort: 'M4 5h10M4 10h7M4 15h4M18 4v16m-4-4 4 4 4-4',
  favorite: 'M12 21 3 12C-3 5 7-1 12 6c5-7 15-1 9 6Z',
  play: 'M6 3v18l15-9z',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  close: 'M5 5l14 14M19 5 5 19',
  add: 'M12 4v16M4 12h16',
  refresh: 'M4 10a8 8 0 0 1 14-4l2 3m0-6v6h-6M20 14A8 8 0 0 1 6 18l-2-3m0 6v-6h6'
};

const Icon = function ({ name, filled = false }: { name: keyof typeof paths; filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
};

export { Icon };
