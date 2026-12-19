const paths = {
  phone: "m7.4 3.5 2.4 4.7-2.3 2a16 16 0 0 0 6.3 6.3l2-2.3 4.7 2.4-.7 3.5a1.5 1.5 0 0 1-1.6 1.1C10 20.3 3.7 14 2.8 5.8a1.5 1.5 0 0 1 1.1-1.6Z",
  display: "M3 4.5h18v13H3zM8 21h8m-4-3.5V21",
  list: "M8 6h13M8 12h13M8 18h13M3.5 6h.5m-.5 6h.5m-.5 6h.5",
  spark: "M10.5 3.5c.9 5.4 2.9 7.4 8.3 8.3-5.4.9-7.4 2.9-8.3 8.3-.9-5.4-2.9-7.4-8.3-8.3 5.4-.9 7.4-2.9 8.3-8.3ZM19.5 2.5v5m-2.5-2.5h5",
  chat: "M20.5 13.5a4 4 0 0 1-4 4H10l-5 4v-4.2a4 4 0 0 1-2-3.5v-6a4 4 0 0 1 4-4h9.5a4 4 0 0 1 4 4ZM7.5 8.5h8.5m-8.5 4h5",
  mic: "M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5.5 11.5v.5a6.5 6.5 0 0 0 13 0v-.5M12 18.5V22m-3 0h6",
  waveform: "M3 10v4m4-8v12m5-16v20m5-16v12m4-8v4",
  headphones: "M3.5 14v-2.5a8.5 8.5 0 0 1 17 0V14M6 12H4.5a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1H6a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2Zm12 0h1.5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H18a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2Z",
  library: "M3.5 4h4v16h-4zM10 4h4v16h-4zm6 .8 3.8-.9 3 15-3.8.8zM4 8h3m3.5 8h3",
  bookmark: "M6 4.5a1.5 1.5 0 0 1 1.5-1.5h9a1.5 1.5 0 0 1 1.5 1.5V21l-6-4-6 4ZM9.5 7.5h5",
  sliders: "M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M9 3.8v4.4m5 1.6v4.4M7 15.8v4.4",
  sidebar: "M4.5 4h15A1.5 1.5 0 0 1 21 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-13A1.5 1.5 0 0 1 4.5 4ZM9 4v16",
  plus: "M12 5v14M5 12h14",
  search: "M16.5 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Zm-1.7 4.8 5.7 5.7",
  pen: "m14.5 5.5 4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12Z",
  trash: "M3.5 6.5h17M9 6V4h6v2M6 7l1 13h10l1-13M10 10.5v6M14 10.5v6",
  close: "m6 6 12 12M18 6 6 18",
  logout: "M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5m5-13 5 5-5 5m-6-5h11",
  moon: "M20.5 14.2A8.7 8.7 0 0 1 9.7 3.5a8.7 8.7 0 1 0 10.8 10.7Z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.5 1.5m11.2 11.2 1.5 1.5m0-14.2-1.5 1.5M6.4 17.6l-1.5 1.5",
  code: "m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18",
  chart: "M4 3.5v17h17M8 15v-4m5 4V7m5 8V9.5",
  book: "M12 6c-3-2-6-2.5-9-2v14.5c3-.5 6 0 9 2 3-2 6-2.5 9-2V4c-3-.5-6 0-9 2Zm0 0v14.5",
  arrowRight: "M4 12h15m-6-6 6 6-6 6",
  arrowUpRight: "M6 18 18 6M7 6h11v11",
  arrowUp: "M12 20V4m-7 7 7-7 7 7",
  chevronRight: "m9 5 7 7-7 7",
  clip: "m8 13 7.5-7.5a3.2 3.2 0 0 1 4.5 4.5l-9.5 9.5A5 5 0 0 1 3.4 13l9-9m-5 11.2a1.6 1.6 0 0 0 2.3 0l7.1-7.1",
  file: "M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm8 0v6h5M8.5 13h7m-7 3.5h5",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4.5h16V16",
  upload: "M12 16V3m-5 5 5-5 5 5M4 16v4.5h16V16",
  shield: "M12 2.8c2.6 1.9 5.4 2.8 8 3.1v5.7c0 4.3-2.8 7.5-8 9.7-5.2-2.2-8-5.4-8-9.7V5.9c2.6-.3 5.4-1.2 8-3.1Zm-3.5 9 2.3 2.3 4.8-5",
  play: "m7 4 13 8-13 8Z",
  stop: "M6 6h12v12H6Z",
  copy: "M9.5 8h10a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1ZM15.5 5V3.5H4v12h1.5",
  check: "m4.5 12.5 5 5 10-11",
  refresh: "M20 4v6h-6M4 20v-6h6M5.4 8a7.5 7.5 0 0 1 12.8-2l1.8 3m-1.4 7a7.5 7.5 0 0 1-12.8 2L4 15",
  cube: "m12 2 9 5v10l-9 5-9-5V7Zm0 10L3 7m9 5 9-5m-9 5v10",
  grid: "M3.5 3.5h6v6h-6Zm11 0h6v6h-6Zm-11 11h6v6h-6Zm11 0h6v6h-6Z",
  history: "M3 5v5h5M3.6 9a8.7 8.7 0 1 1-.1 5.4M12 7v5l3.5 2",
  image: "M4.5 3.5h15a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Zm-.7 13.5L9 12l4 4 3-3 4.5 4.5M16 8a1.1 1.1 0 1 1-2.2 0A1.1 1.1 0 0 1 16 8Z",
  wand: "m3.5 20.5 12-12 3 3-12 12Zm9.3-9.3 3 3M7 2v6M4 5h6m9-3v4m-2-2h4",
  user: "M16 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-12 13a8 6.5 0 0 1 16 0",
  terminal: "M3 4.5h18v15H3Zm4 4 3 3-3 3m6 0h4",
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18, className = "" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className={`ui-icon ${className}`.trimEnd()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
