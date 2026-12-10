import { useEffect, useState } from 'react';
import { api } from '../../api';
import Modal from './Modal';

function linkUrl(key) {
  return `${window.location.origin}/s/${key}`;
}

// Each studio's permanent link for its secretary, with copy and renew.
export default function LinksDialog({ onClose, onError, onNotice, askConfirm }) {
  const [links, setLinks] = useState(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.get('/api/links')
      .then((data) => {
        if (!cancelled) setLinks(data.links);
      })
      .catch((error) => {
        if (cancelled) return;
        onError(error.message);
        onClose();
      });
    return () => {
      cancelled = true;
    };
  }, [onClose, onError]);

  async function copyLink(link) {
    try {
      await navigator.clipboard.writeText(linkUrl(link.key));
      setCopied(link.studio);
    } catch {
      onError('לא הצלחתי להעתיק. אפשר לסמן את הקישור ולהעתיק ידנית.');
    }
  }

  function askRenew(link) {
    askConfirm({
      text: `ליצור קישור חדש ל${link.name}? הקישור הישן יפסיק לעבוד מיד, וצריך יהיה לשלוח למזכירה את החדש.`,
      action: 'קישור חדש',
      run: async () => {
        try {
          const renewed = await api.post(`/api/links/${link.studio}/renew`);
          setLinks((current) => current.map((item) => (item.studio === renewed.studio ? renewed : item)));
          setCopied('');
          onNotice(`נוצר קישור חדש ל${renewed.name}`);
        } catch (error) {
          onError(error.message);
        }
      },
    });
  }

  if (!links) return null;

  return (
    <Modal label="קישורים לסטודיואים" wide onBackdrop={onClose}>
      <h2>קישורים לסטודיואים</h2>
      <p className="note">כל קישור פותח ישר את הגיליון של הסטודיו, בלי סיסמה. מי שיש לה את הקישור יכולה לרשום ולערוך הגעות באותו סטודיו, אז שולחים אותו רק למזכירה. אם קישור הגיע למישהי אחרת, יוצרים חדש והישן מפסיק לעבוד.</p>
      <div className="link-list">
        {links.map((link) => (
          <div className="link-row" key={link.studio}>
            <span className="link-name">{link.name}</span>
            <input readOnly dir="ltr" value={linkUrl(link.key)} onFocus={(event) => event.target.select()} />
            <button type="button" className="primary" onClick={() => copyLink(link)}>
              {copied === link.studio ? 'הועתק' : 'העתקה'}
            </button>
            <button type="button" className="ghost" onClick={() => askRenew(link)}>קישור חדש</button>
          </div>
        ))}
      </div>
      <div className="modal-actions">
        <button type="button" className="ghost" onClick={onClose}>סגירה</button>
      </div>
    </Modal>
  );
}
