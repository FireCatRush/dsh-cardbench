const paths = {
  board: 'M4 4h7v9H4z M14 4h6v5h-6z M14 12h6v8h-6z M4 16h7v4H4z',
  tree: 'M4 3.5h5v5H4z M15 10h5v5h-5z M15 17.5h5v5h-5z M6.5 8.5v9a2.5 2.5 0 0 0 2.5 2.5h6 M6.5 12.5H15',
  archive: 'M3.5 4.5h17v4h-17z M5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-10 M10 12.5h4',
  back: 'm10 5-7 7 7 7 M3 12h17',
  refresh: 'M20 9a8 8 0 1 0 .2 5 M20 4.5V9h-4.5',
  versions: 'M12 3v11m-4-4 4 4 4-4 M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4',
  search: 'M15.5 15.5 21 21 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0z',
  pencil: 'm4 16-1 5 5-1L20 8l-4-4z M13.5 6.5l4 4',
  chevronDown: 'm6 9 6 6 6-6',
  chevronRight: 'm9 6 6 6-6 6',
  open: 'M13 5h6v6 M19 5l-9 9 M9 5H6a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3',
  settings: 'M3 7h6m4 0h8M3 17h10m4 0h4 M9 4v6h4V4z M13 14v6h4v-6z',
  grid: 'M4 4h6.5v6.5H4z M13.5 4H20v6.5h-6.5z M4 13.5h6.5V20H4z M13.5 13.5H20V20h-6.5z',
  split: 'M3 4.5h18v15H3z M14.5 4.5v15 M14.5 12H21',
  canvas: 'M3 4h9v7H3z M14 8h7v7h-7z M6 15h6v5H6z',
  note: 'M6 3.5h12A1.5 1.5 0 0 1 19.5 5v9.5l-6 6H6A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5z M13.5 20v-4a1.5 1.5 0 0 1 1.5-1.5h4 M8 8h8 M8 11.5h5',
}

export function createBoardIcon(React) {
  return function BoardIcon({ name, size = 18 }) {
    return React.createElement('svg', {
      className: 'cb-glyph', width: size, height: size, viewBox: '0 0 24 24',
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
      strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    }, React.createElement('path', { d: paths[name] }))
  }
}
