import { useEffect, useState } from 'react';
import { api } from '../../api';
import Modal from './Modal';

// The bot's MCP address and key. The key is shown once, right after it is made.
export default function BotKeyDialog({ onClose, onError, onNotice, askConfirm }) {
  const [botKey, setBotKey] = useState(null);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.get('/api/bot-key')
      .then((data) => {
        if (!cancelled) setBotKey(data);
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

  async function copyText(text, which) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
    } catch {
      onError('לא הצלחתי להעתיק. אפשר לסמן ולהעתיק ידנית.');
    }
  }

  function askNewKey() {
    const run = async () => {
      try {
        setBotKey(await api.post('/api/bot-key'));
        setCopied('');
      } catch (error) {
        onError(error.message);
      }
    };
    if (!botKey?.active) {
      run();
      return;
    }
    askConfirm({
      text: 'ליצור מפתח חדש לבוט? הכתובת והמפתח הישנים יפסיקו לעבוד מיד, וצריך יהיה להכניס לבוט את החדשים.',
      action: 'מפתח חדש',
      run,
    });
  }

  function askRemoveKey() {
    askConfirm({
      text: 'לבטל את מפתח הבוט? הבוט לא יוכל לקרוא או לשנות את הגיליונות עד שייווצר מפתח חדש.',
      action: 'ביטול המפתח',
      run: async () => {
        try {
          setBotKey(await api.del('/api/bot-key'));
          onNotice('מפתח הבוט בוטל');
        } catch (error) {
          onError(error.message);
        }
      },
    });
  }

  if (!botKey) return null;

  const origin = window.location.origin;
  const rows = botKey.key ? [
    { id: 'bot-url', label: 'כתובת סודית', value: `${origin}/mcp/${botKey.key}`, primary: true },
    { id: 'bot-base', label: 'או: כתובת', value: `${origin}/mcp` },
    { id: 'bot-key', label: 'ומפתח', value: botKey.key },
  ] : [];

  return (
    <Modal label="חיבור לבוט" wide onBackdrop={onClose}>
      <h2>חיבור לבוט</h2>
      <p className="note">בוט עם הכתובת הסודית יכול לקרוא ולשנות מטופלות, התחייבויות והגעות בכל שלושת הסטודיואים. כל שינוי שלו נרשם ביומן עם הערך הקודם. בבוט מוסיפים מחבר MCP מותאם אישית ומדביקים את הכתובת. מי שיש לה את הכתובת נכנסת, אז נותנים אותה רק לבוט.</p>
      {rows.length ? (
        <div className="link-list">
          {rows.map((row) => (
            <div className="link-row" key={row.id}>
              <span className="link-name">{row.label}</span>
              <input readOnly dir="ltr" value={row.value} onFocus={(event) => event.target.select()} />
              <button type="button" className={row.primary ? 'primary' : 'ghost'} onClick={() => copyText(row.value, row.id)}>
                {copied === row.id ? 'הועתק' : 'העתקה'}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <p className="note">
        {botKey.key
          ? 'בדרך כלל מספיקה הכתובת הסודית. כתובת ומפתח בנפרד הם לבוט שיש לו שדה מוסתר למפתח (Authorization: Bearer). הם מוצגים רק עכשיו, אז מעתיקים לפני הסגירה. אם אבדו, יוצרים חדשים.'
          : botKey.active
            ? `יש מפתח פעיל מ-${new Date(botKey.created_at).toLocaleDateString('he-IL')}. הכתובת הסודית לא מוצגת שוב. אם צריך אותה, יוצרים מפתח חדש, והכתובת הישנה מפסיקה לעבוד.`
            : 'עדיין אין מפתח, והבוט לא יכול להתחבר.'}
      </p>
      <div className="modal-actions">
        <button type="button" className="primary" onClick={askNewKey}>{botKey.active ? 'מפתח חדש' : 'יצירת מפתח'}</button>
        {botKey.active ? <button type="button" className="ghost" onClick={askRemoveKey}>ביטול המפתח</button> : null}
        <button type="button" className="ghost" onClick={onClose}>סגירה</button>
      </div>
    </Modal>
  );
}
