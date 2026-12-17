interface TicketDocumentContent {
    title: string;
    imageSrc: string;
    imageAlt: string;
    noticeTitle: string;
    noticeText: string;
    dir: 'ltr' | 'rtl';
}

const styles = `
* { margin: 0; padding: 0; box-sizing: border-box; }
body { background: #0f0f1a; min-height: 100vh; display: flex; flex-direction: column; align-items: center; padding: 32px 16px; font-family: Arial, sans-serif; }
.notice { background: linear-gradient(135deg, #6c3ce0, #a855f7); color: #fff; border-radius: 14px; padding: 18px 28px; max-width: 620px; width: 100%; margin-bottom: 24px; text-align: center; box-shadow: 0 4px 24px rgba(108,60,224,0.4); }
.notice h2 { font-size: 1.1rem; font-weight: 700; margin-bottom: 6px; letter-spacing: 0.02em; }
.notice p { font-size: 0.9rem; opacity: 0.88; line-height: 1.5; }
img { max-width: 620px; width: 100%; border-radius: 14px; box-shadow: 0 8px 40px rgba(0,0,0,0.5); }
`;

/**
 * Replaces the content of `doc` with a printable ticket view. Every value is
 * assigned through DOM properties, so none of it is parsed as markup.
 */
export const renderTicketDocument = (doc: Document, content: TicketDocumentContent): void => {
    const meta = doc.createElement('meta');
    meta.name = 'viewport';
    meta.content = 'width=device-width, initial-scale=1.0';
    const title = doc.createElement('title');
    title.textContent = content.title;
    const style = doc.createElement('style');
    style.textContent = styles;
    doc.head.replaceChildren(meta, title, style);

    const notice = doc.createElement('div');
    notice.className = 'notice';
    notice.dir = content.dir;
    const heading = doc.createElement('h2');
    heading.textContent = content.noticeTitle;
    const text = doc.createElement('p');
    text.textContent = content.noticeText;
    notice.append(heading, text);

    const image = doc.createElement('img');
    image.src = content.imageSrc;
    image.alt = content.imageAlt;
    doc.body.replaceChildren(notice, image);
};
