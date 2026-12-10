import Modal from './Modal';

// Asks before a step that can't be taken back. confirm: { text, action?, run }.
// Without an action label it is a delete, with a red button.
export default function ConfirmDialog({ confirm, onClose }) {
  function accept() {
    onClose();
    confirm.run();
  }

  return (
    <Modal>
      <p>{confirm.text}</p>
      <div className="modal-actions">
        <button type="button" className={confirm.action ? 'primary' : 'danger'} onClick={accept}>{confirm.action || 'מחיקה'}</button>
        <button type="button" className="ghost" onClick={onClose}>ביטול</button>
      </div>
    </Modal>
  );
}
