// Buffer links need 1-based cell positions, not JS string offsets. Keep a
// map through wide/combined characters and xterm's soft-wrapped rows.
(function (root) {
  const paths = typeof module !== 'undefined' ? require('../shared/pathLinks') : root.PathLinks;
  function links(buffer, y, cols) {
    let row = y - 1;
    while (row > 0 && buffer.getLine(row)?.isWrapped) {
      if ((y - row) * cols > 8192) return [];
      row--;
    }
    let text = '';
    const cells = [];
    do {
      const line = buffer.getLine(row);
      if (!line || text.length + cols > 8192) return [];
      for (let x = 0; x < cols; x++) {
        const cell = line.getCell(x);
        if (!cell?.getWidth()) continue;
        const chars = cell.getChars() || ' ';
        for (let i=0; i<chars.length; i++) cells.push({x:x+1,y:row+1});
        text += chars;
      }
      row++;
    } while (buffer.getLine(row)?.isWrapped);
    return paths.matches(text).map(({path,start,end}) => ({
      text:path,range:{start:cells[start],end:cells[end-1]},
    })).filter(link => link.range.start.y <= y && link.range.end.y >= y);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {links};
  else root.TermPaths = {links};
})(typeof window === 'undefined' ? globalThis : window);
