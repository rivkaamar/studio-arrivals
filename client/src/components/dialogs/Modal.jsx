// The dark backdrop and the dialog box. With onBackdrop, a click outside the box closes it.
export default function Modal({ label, wide = false, className = '', onBackdrop, children }) {
  return (
    <div
      className="modal-back"
      onMouseDown={onBackdrop ? (event) => {
        if (event.target === event.currentTarget) onBackdrop();
      } : undefined}
    >
      <div className={['modal', wide ? 'wide' : '', className].filter(Boolean).join(' ')} role="dialog" aria-label={label}>
        {children}
      </div>
    </div>
  );
}
