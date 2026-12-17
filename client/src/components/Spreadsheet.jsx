import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { columnLetter } from '../format';
import DatePicker from './DatePicker';

// Every sheet shows at least this many rows by default.
const DEFAULT_ROWS = 1000;

export default function Spreadsheet({
  columns,
  rows,
  draft,
  blankRow,
  onCommit,
  onDeleteRows,
  onError,
  onInfo,
}) {
  const gridRef = useRef(null);
  const editorRef = useRef(null);
  const formulaRef = useRef(null);
  const focusAfterLoad = useRef(null);
  const highlightMoved = useRef(false);
  const infoAt = useRef(0);
  const [active, setActive] = useState({ r: 0, c: 0 });
  // Selection: a rectangle between `anchor` and `active` (like Excel).
  // mode 'row' spans all columns, mode 'col' spans all data rows.
  const [mode, setMode] = useState('cell');
  const [anchor, setAnchor] = useState(null);
  const dragging = useRef(false);
  const rowMode = mode === 'row';
  function setRowMode(on) {
    setMode(on ? 'row' : 'cell');
    setAnchor(null);
  }
  const [editing, setEditing] = useState(null);
  const [highlight, setHighlight] = useState(0);
  const [menuPos, setMenuPos] = useState(null);
  const [filler, setFiller] = useState(DEFAULT_ROWS);
  // The right-click menu, like Google Sheets: { x, y, r1, r2 }.
  const [rowMenu, setRowMenu] = useState(null);
  const scrollRef = useRef(null);

  const dataLast = draft ? rows.length : Math.max(rows.length - 1, 0);
  const lastRow = Math.max(dataLast, rows.length + (draft ? 1 : 0) + filler - 1);

  function getRow(index) {
    if (index < rows.length && rows[index] != null) return rows[index];
    if (blankRow) return blankRow(index);
    if (draft && index === rows.length) return draft;
    return null;
  }

  function isEditable(column, row) {
    return Boolean(column?.editable && row && !column.readOnly);
  }

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const measure = () => {
      const used = rows.length + (draft ? 1 : 0);
      const room = Math.ceil((element.clientHeight - 32) / 24);
      setFiller(Math.max(blankRow ? 20 : 8, room - used, DEFAULT_ROWS - used));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [rows.length, draft, Boolean(blankRow)]);

  useEffect(() => {
    setActive((current) => ({
      r: Math.min(current.r, lastRow),
      c: Math.min(current.c, Math.max(columns.length - 1, 0)),
    }));
  }, [lastRow, columns.length]);

  useEffect(() => {
    const request = focusAfterLoad.current;
    if (!request) return;
    focusAfterLoad.current = null;
    if (request.draft) {
      setActive({ r: rows.length, c: 0 });
      setRowMode(false);
      gridRef.current?.focus();
      return;
    }
    const index = rows.findIndex((row) => row.id === request.id);
    if (index < 0) return;
    const dest = destination(index, request.c, request.dir);
    setActive(dest);
    setRowMode(false);
    gridRef.current?.focus();
  }, [rows, draft]);

  useEffect(() => {
    const stop = () => {
      dragging.current = false;
    };
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
  }, []);

  useEffect(() => {
    if (!rowMenu) return undefined;
    const close = (event) => {
      if (event.type === 'keydown' && event.key !== 'Escape') return;
      if (event.target?.closest?.('.row-menu')) return;
      setRowMenu(null);
    };
    const scroller = scrollRef.current;
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    window.addEventListener('resize', close);
    scroller?.addEventListener('scroll', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
      window.removeEventListener('resize', close);
      scroller?.removeEventListener('scroll', close);
    };
  }, [rowMenu]);

  useEffect(() => {
    const cell = scrollRef.current?.querySelector(`[data-cell="${active.r}-${active.c}"]`);
    cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  useEffect(() => {
    if (!editing) return undefined;
    const element = editing.via === 'formula' ? formulaRef.current : editorRef.current;
    element?.focus();
    return undefined;
  }, [editing?.token]);

  const activeColumn = columns[active.c];
  const activeRow = getRow(active.r);
  const suggestions = editing?.column?.suggest ? editing.column.suggest(editing.value) : [];

  useEffect(() => {
    if (!editing || !suggestions.length) {
      setMenuPos(null);
      return undefined;
    }
    const cell = scrollRef.current?.querySelector(`[data-cell="${editing.r}-${editing.c}"]`);
    if (!cell) return undefined;
    const place = () => {
      const rect = cell.getBoundingClientRect();
      setMenuPos({
        top: rect.bottom,
        right: Math.max(8, window.innerWidth - rect.right),
        width: Math.max(rect.width, 280),
      });
    };
    place();
    const scroller = scrollRef.current;
    scroller?.addEventListener('scroll', place);
    window.addEventListener('resize', place);
    return () => {
      scroller?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [editing?.token, editing?.value, suggestions.length]);

  function destination(r, c, dir) {
    if (!dir) return { r, c };
    if (dir === 'down') return clamp(r + 1, c);
    if (dir === 'up') return clamp(r - 1, c);
    if (dir === 'next') {
      if (c + 1 < columns.length) return { r, c: c + 1 };
      return clamp(r + 1, 0);
    }
    if (dir === 'prev') {
      if (c - 1 >= 0) return { r, c: c - 1 };
      return clamp(r - 1, columns.length - 1);
    }
    return { r, c };
  }

  function clamp(r, c) {
    return {
      r: Math.max(0, Math.min(lastRow, r)),
      c: Math.max(0, Math.min(columns.length - 1, c)),
    };
  }

  const start = anchor ?? active;
  const dataEnd = Math.max(rows.length - 1, 0);
  const range = {
    r1: mode === 'col' ? 0 : Math.min(start.r, active.r),
    r2: mode === 'col' ? dataEnd : Math.max(start.r, active.r),
    c1: mode === 'row' ? 0 : Math.min(start.c, active.c),
    c2: mode === 'row' ? columns.length - 1 : Math.max(start.c, active.c),
  };
  const multi = range.r1 !== range.r2 || range.c1 !== range.c2;

  // The sheet rows r1..r2 that hold something: saved rows, and the empty rows between them.
  // The endless empty rows after the last one are not part of it.
  function rowsToDelete(r1, r2) {
    const indexes = [];
    const saved = [];
    for (let index = r1; index <= Math.min(r2, rows.length - 1); index += 1) {
      const row = rows[index];
      if (!row) continue;
      indexes.push(index);
      if (!row.draft) saved.push(row);
    }
    return { indexes, rows: saved };
  }

  function deleteRows(r1, r2) {
    setRowMenu(null);
    const target = rowsToDelete(r1, r2);
    if (!target.indexes.length) {
      onInfo?.('אין כאן שורות למחיקה');
      return;
    }
    onDeleteRows?.(target);
    gridRef.current?.focus();
  }

  // Right-click on a row number or a cell. Inside the selection the menu is for all its rows;
  // elsewhere it selects that row (or cell) first, like Google Sheets.
  function openRowMenu(event, index, columnIndex) {
    if (!onDeleteRows) return;
    event.preventDefault();
    if (editing) commitText(editing, null);
    let r1 = index;
    let r2 = index;
    if (index >= range.r1 && index <= range.r2 && (columnIndex == null || mode !== 'cell' || inRange(index, columnIndex))) {
      r1 = range.r1;
      r2 = range.r2;
    } else if (columnIndex == null) {
      setRowMode(true);
      setActive({ r: index, c: active.c });
    } else {
      setRowMode(false);
      setActive({ r: index, c: columnIndex });
    }
    setRowMenu({ x: event.clientX, y: event.clientY, r1, r2 });
    gridRef.current?.focus();
  }

  function inRange(r, c) {
    return r >= range.r1 && r <= range.r2 && c >= range.c1 && c <= range.c2;
  }

  // Shift+click / Shift+arrows / drag: keep the anchor, move the active corner.
  function extendTo(r, c) {
    if (!anchor) setAnchor(active);
    setActive(clamp(r, c));
  }

  function extend(dir) {
    const step = { next: [0, 1], prev: [0, -1], down: [1, 0], up: [-1, 0] }[dir];
    if (!step) return;
    extendTo(active.r + step[0], active.c + step[1]);
  }

  function cleanCell(value) {
    return String(value ?? '').replace(/[\t\r\n]+/g, ' ');
  }

  function copySelection() {
    const lines = [];
    for (let r = range.r1; r <= range.r2; r += 1) {
      const row = getRow(r);
      const cells = [];
      for (let c = range.c1; c <= range.c2; c += 1) {
        cells.push(row && !row.draft ? cleanCell(columns[c].getValue(row)) : '');
      }
      lines.push(cells.join('\t'));
    }
    while (lines.length > 1 && !lines[lines.length - 1].replace(/\t/g, '').trim()) lines.pop();
    const text = lines.join('\n');
    navigator.clipboard?.writeText(text).then(() => {
      if (multi) {
        const count = lines.length * (range.c2 - range.c1 + 1);
        onInfo?.(`הועתקו ${count} תאים`);
      }
    }).catch(() => {});
  }

function notifyLocked(message) {
  const now = Date.now();
  if (now - infoAt.current < 1800) return;
  infoAt.current = now;
  onInfo?.(message || 'העמודה הזו מחושבת אוטומטית ואי אפשר לערוך אותה');
}

function startEdit(r, c, { via = 'cell', value } = {}) {
  const column = columns[c];
  const row = getRow(r);
  if (!row || !isEditable(column, row)) {
    if (row) notifyLocked(column?.lockMessage);
    return;
  }
    highlightMoved.current = false;
    setHighlight(0);
    setRowMode(false);
    setActive({ r, c });
    setEditing({
      r,
      c,
      value: value != null ? value : column.getEditValue(row),
      via,
      token: Date.now(),
      column,
    });
  }

  async function applyValue(session, value, dir) {
    const row = getRow(session.r);
    const column = columns[session.c];
    setEditing(null);
    setMenuPos(null);
    try {
      const result = await onCommit(row, column, value);
      if (result?.created) {
        if (result.slot == null) focusAfterLoad.current = { draft: true };
        else {
          setActive({ r: result.slot + 1, c: 0 });
          setRowMode(false);
        }
        gridRef.current?.focus();
        return;
      }
      if (result?.id != null && dir) {
        focusAfterLoad.current = { id: result.id, dir, c: session.c };
        return;
      }
      if (dir) {
        setActive(destination(session.r, session.c, dir));
        setRowMode(false);
      }
      gridRef.current?.focus();
    } catch (error) {
      setEditing({ ...session, token: Date.now() });
      onError?.(error.message);
    }
  }

  function commitText(session, dir) {
    const column = columns[session.c];
    const text = String(session.value ?? '');
    const list = column.suggest ? column.suggest(text) : [];
    if (list.length && (text.trim() || highlightMoved.current)) {
      const index = Math.min(highlight, list.length - 1);
      applyValue(session, list[index].value, dir);
      return;
    }
    let parsed;
    try {
      parsed = column.parse(text);
    } catch (error) {
      onError?.(error.message);
      return;
    }
    applyValue(session, parsed, dir);
  }

  function move(dir) {
    if (editing) {
      commitText(editing, dir);
      return;
    }
    setActive((current) => destination(current.r, current.c, dir));
    setRowMode(false);
  }

  function onGridKeyDown(event) {
    if (event.target !== gridRef.current) return;
    const column = columns[active.c];
    const row = getRow(active.r);
    const arrowDir = { ArrowLeft: 'next', ArrowRight: 'prev', ArrowDown: 'down', ArrowUp: 'up' }[event.key];
    if (arrowDir && event.shiftKey) {
      event.preventDefault();
      if (mode !== 'cell') {
        setAnchor({ r: range.r1, c: range.c1 });
        setActive({ r: range.r2, c: range.c2 });
        setMode('cell');
      }
      extend(arrowDir);
      return;
    }
    if (event.key === 'Escape' && (multi || mode !== 'cell')) {
      event.preventDefault();
      setRowMode(false);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      setMode('cell');
      setAnchor({ r: 0, c: 0 });
      setActive({ r: dataEnd, c: columns.length - 1 });
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      move('next');
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      move('prev');
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      move('down');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move('up');
    } else if (event.key === 'Tab') {
      event.preventDefault();
      move(event.shiftKey ? 'prev' : 'next');
    } else if (event.key === 'Enter') {
      event.preventDefault();
      move(event.shiftKey ? 'up' : 'down');
    } else if (event.key === 'F2') {
      event.preventDefault();
      startEdit(active.r, active.c);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      if (rowMode && onDeleteRows) {
        deleteRows(range.r1, range.r2);
        return;
      }
      if (!isEditable(column, row)) return;
      let parsed;
      try {
        parsed = column.parse('');
      } catch (error) {
        onError?.(error.message);
        return;
      }
      applyValue({ r: active.r, c: active.c, value: '', via: 'cell', token: 0, column }, parsed, null);
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c') {
      event.preventDefault();
      copySelection();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'v') {
      event.preventDefault();
      if (!isEditable(column, row)) {
        notifyLocked();
        return;
      }
      navigator.clipboard?.readText().then((text) => {
        startEdit(active.r, active.c, { value: text });
      }).catch(() => {});
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      startEdit(active.r, active.c, { value: event.key });
    }
  }

  function onEditorKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setEditing(null);
      setMenuPos(null);
      gridRef.current?.focus();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      commitText(editing, event.shiftKey ? 'up' : 'down');
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      commitText(editing, event.shiftKey ? 'prev' : 'next');
      return;
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestions.length) {
      event.preventDefault();
      highlightMoved.current = true;
      setHighlight((current) => {
        const next = event.key === 'ArrowDown' ? current + 1 : current - 1;
        return Math.max(0, Math.min(suggestions.length - 1, next));
      });
    }
  }

  function selectCell(event, r, c) {
    event.preventDefault();
    if (event.button !== 0) return;
    if (editing && (editing.r !== r || editing.c !== c)) {
      commitText(editing, null);
    }
    dragging.current = 'cell';
    if (event.shiftKey && !editing) {
      if (mode !== 'cell') {
        setAnchor({ r: range.r1, c: range.c1 });
        setMode('cell');
        setActive({ r, c });
      } else {
        extendTo(r, c);
      }
    } else {
      setActive({ r, c });
      setRowMode(false);
    }
    gridRef.current?.focus();
  }

  function selectRow(event, index) {
    event.preventDefault();
    if (event.button !== 0) return;
    if (editing) commitText(editing, null);
    dragging.current = 'row';
    if (event.shiftKey && mode === 'row') {
      extendTo(index, active.c);
    } else {
      setRowMode(true);
      setActive({ r: index, c: active.c });
    }
    gridRef.current?.focus();
  }

  function selectColumn(event, index) {
    event.preventDefault();
    if (event.button !== 0) return;
    if (editing) commitText(editing, null);
    dragging.current = 'col';
    if (event.shiftKey && mode === 'col') {
      if (!anchor) setAnchor(active);
      setActive({ r: 0, c: index });
    } else {
      setMode('col');
      setAnchor(null);
      setActive({ r: 0, c: index });
    }
    gridRef.current?.focus();
  }

  function dragOver(r, c) {
    if (!dragging.current) return;
    if (dragging.current === 'cell') extendTo(r, c);
    else if (dragging.current === 'row' && r != null) extendTo(r, active.c);
    else if (dragging.current === 'col' && c != null) {
      if (!anchor) setAnchor(active);
      setActive({ r: 0, c });
    }
  }

  const formulaText = editing ? editing.value : activeRow && activeColumn ? activeColumn.getValue(activeRow) : '';
  const canEditFormula = Boolean(activeRow && activeColumn && isEditable(activeColumn, activeRow));
  const reference = multi
    ? `${columnLetter(range.c1)}${range.r1 + 1}:${columnLetter(range.c2)}${range.r2 + 1}`
    : `${columnLetter(active.c)}${active.r + 1}`;

  return (
    <div className="sheet-body">
      <div className="formula-bar">
        <div className="name-box">{reference}</div>
        <div className="fx" aria-hidden="true">fx</div>
        <input
          ref={formulaRef}
          className="formula-input"
          value={formulaText}
          readOnly={!canEditFormula}
          spellCheck={false}
          autoComplete="off"
          aria-label="שורת הנוסחה"
          onFocus={() => {
            if (!canEditFormula || (editing && editing.r === active.r && editing.c === active.c)) return;
            startEdit(active.r, active.c, { via: 'formula' });
          }}
          onChange={(event) => {
            if (!canEditFormula) return;
            if (!editing || editing.r !== active.r || editing.c !== active.c) {
              startEdit(active.r, active.c, { via: 'formula', value: event.target.value });
              return;
            }
            highlightMoved.current = false;
            setHighlight(0);
            setEditing({ ...editing, value: event.target.value, via: 'formula' });
          }}
          onKeyDown={onEditorKeyDown}
        />
      </div>
      <div className="grid-scroll" ref={scrollRef}>
        <div
          className="grid-focus"
          ref={gridRef}
          tabIndex={0}
          onKeyDown={onGridKeyDown}
          role="grid"
          aria-label="גיליון"
        >
          <table className="sheet">
            <colgroup>
              <col className="row-col" />
              {columns.map((column) => (
                <col key={column.key} style={{ width: column.width }} />
              ))}
              <col className="fill-col" />
            </colgroup>
            <thead>
              <tr>
                <th className="rowhead corner" />
                {columns.map((column, index) => (
                  <th
                    key={column.key}
                    className={index >= range.c1 && index <= range.c2 ? 'col-active' : undefined}
                    onMouseDown={(event) => selectColumn(event, index)}
                    onMouseEnter={() => dragOver(null, index)}
                  >
                    <span className="letter">{columnLetter(index)}</span>
                    {column.title}
                  </th>
                ))}
                <th className="fill-cell" aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows.length + (draft ? 1 : 0) + filler }, (_, index) => {
                const row = getRow(index);
                const isFiller = !row;
                const rowInRange = index >= range.r1 && index <= range.r2;
                return (
                  <tr key={row?.id ?? (row?.draft ? `draft-${row.slot ?? index}` : `empty-${index}`)}>
                    <td
                      className={`rowhead${rowInRange ? ' row-active' : ''}`}
                      onMouseDown={(event) => selectRow(event, index)}
                      onMouseEnter={() => dragOver(index, null)}
                      onContextMenu={(event) => openRowMenu(event, index, null)}
                    >
                      {index + 1}
                    </td>
                    {columns.map((column, columnIndex) => {
                      const selected = active.r === index && active.c === columnIndex && mode === 'cell';
                      const isEditing = editing && editing.r === index && editing.c === columnIndex;
                      const text = row ? column.getValue(row) : '';
                      const className = [
                        selected ? 'active' : '',
                        (multi || mode !== 'cell') && inRange(index, columnIndex) ? 'in-range' : '',
                        row ? column.getClass?.(row) || '' : '',
                        column.align === 'center' ? 'center' : '',
                      ].filter(Boolean).join(' ');
                      return (
                        <td
                          key={column.key}
                          className={className}
                          data-cell={`${index}-${columnIndex}`}
                          title={text}
                          onMouseDown={(event) => selectCell(event, index, columnIndex)}
                          onMouseEnter={() => dragOver(index, columnIndex)}
                          onContextMenu={(event) => openRowMenu(event, index, columnIndex)}
                          onDoubleClick={() => {
                            if (!isFiller) startEdit(index, columnIndex);
                          }}
                        >
                          {isEditing ? (
                            <input
                              ref={editorRef}
                              className="editor"
                              value={editing.value}
                              spellCheck={false}
                              autoComplete="off"
                              onChange={(event) => {
                                highlightMoved.current = false;
                                setHighlight(0);
                                setEditing({ ...editing, value: event.target.value });
                              }}
                              onKeyDown={onEditorKeyDown}
                            />
                          ) : (
                            <span className="cell-text">{text}</span>
                          )}
                        </td>
                      );
                    })}
                    <td className="fill-cell" aria-hidden="true" />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      {editing?.column?.picker ? (
        <DatePicker
          anchorSelector={`[data-cell="${editing.r}-${editing.c}"]`}
          value={editing.value}
          mode={editing.column.picker}
          onSelect={(text) => {
            let parsed;
            try {
              parsed = columns[editing.c].parse(text);
            } catch (error) {
              onError?.(error.message);
              return;
            }
            applyValue(editing, parsed, null);
          }}
        />
      ) : null}
      {rowMenu
        ? createPortal(
            <div
              className="menu-pop row-menu"
              role="menu"
              style={{ top: Math.min(rowMenu.y, window.innerHeight - 70), right: Math.min(Math.max(8, window.innerWidth - rowMenu.x), window.innerWidth - 240) }}
            >
              <button type="button" role="menuitem" onClick={() => deleteRows(rowMenu.r1, rowMenu.r2)}>
                {rowMenu.r1 === rowMenu.r2
                  ? `מחיקת שורה ${rowMenu.r1 + 1}`
                  : `מחיקת שורות ${rowMenu.r1 + 1}–${rowMenu.r2 + 1}`}
              </button>
            </div>,
            document.body,
          )
        : null}
      {menuPos && suggestions.length
        ? createPortal(
            <div
              className="suggest"
              style={{ top: menuPos.top, right: menuPos.right, width: menuPos.width }}
              role="listbox"
            >
              {suggestions.map((item, index) => (
                <button
                  key={item.key}
                  type="button"
                  role="option"
                  className={index === highlight ? 'suggest-item active' : 'suggest-item'}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    applyValue(editing, item.value, 'down');
                  }}
                  onMouseEnter={() => setHighlight(index)}
                >
                  <span>{item.label}</span>
                  {item.hint ? <small>{item.hint}</small> : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
