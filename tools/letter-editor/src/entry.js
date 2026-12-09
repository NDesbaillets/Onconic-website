// Éditeur du texte des lettres : Tiptap (ProseMirror), schéma sans aucun attribut.
// Expose l'objet global LetterEditor (voir tools/letter-editor/README.md).
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import { Heading } from "@tiptap/extension-heading";
import { Bold } from "@tiptap/extension-bold";
import { Italic } from "@tiptap/extension-italic";
import { Underline } from "@tiptap/extension-underline";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { BulletList } from "@tiptap/extension-bullet-list";
import { OrderedList } from "@tiptap/extension-ordered-list";
import { ListItem } from "@tiptap/extension-list-item";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import { UndoRedo } from "@tiptap/extensions";

// Aucun attribut : colspan, rowspan, colwidth, style et class sont ignorés
const noAttrs = { addAttributes: () => ({}) };
// Cellules : colspan, rowspan et colwidth restent des attributs internes (requis par prosemirror-tables), jamais lus ni écrits en HTML
const hidden = (def) => ({ default: def, parseHTML: () => def, renderHTML: () => ({}) });
const cellAttrs = { addAttributes: () => ({ colspan: hidden(1), rowspan: hidden(1), colwidth: hidden(null) }) };

const extensions = [
  Document, Paragraph.extend(noAttrs), Text,
  Heading.configure({ levels: [1, 2, 3, 4] }).extend(noAttrs),
  Bold, Italic, Underline, Subscript, Superscript,
  BulletList, OrderedList, ListItem, HardBreak,
  Table.configure({ resizable: false }), TableRow, TableCell.extend(cellAttrs), TableHeader.extend(cellAttrs),
  UndoRedo
];

function create(element, html, options) {
  const opts = options || {};
  const editor = new Editor({
    element, extensions, content: html || "", editable: opts.editable !== false,
    injectCSS: false, // la CSP interdit la balise style injectée : styles dans assets/css/letter-editor.css
    editorProps: {
      attributes: { class: "letter-editor-content", role: "textbox", "aria-multiline": "true", "aria-label": opts.label || "Texte de la lettre" },
      // Collage : texte brut seulement si demandé ; sinon le schéma filtre le HTML collé
      handlePaste: (view, event) => {
        if (!(opts.plainPaste && opts.plainPaste())) return false;
        const text = event.clipboardData && event.clipboardData.getData("text/plain");
        if (!text) return false;
        view.dispatch(view.state.tr.insertText(text));
        return true;
      }
    },
    onUpdate: () => opts.onChange && opts.onChange(),
    onSelectionUpdate: () => opts.onChange && opts.onChange()
  });
  let baseline = editor.getHTML();
  const c = () => editor.chain().focus();
  const commands = {
    paragraph: () => c().setParagraph().run(),
    heading: (n) => c().toggleHeading({ level: n }).run(),
    bold: () => c().toggleBold().run(),
    italic: () => c().toggleItalic().run(),
    underline: () => c().toggleUnderline().run(),
    sup: () => c().toggleSuperscript().run(),
    sub: () => c().toggleSubscript().run(),
    bulletList: () => c().toggleBulletList().run(),
    orderedList: () => c().toggleOrderedList().run(),
    insertTable: () => c().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run(),
    addRow: () => c().addRowAfter().run(),
    deleteRow: () => c().deleteRow().run(),
    addColumn: () => c().addColumnAfter().run(),
    deleteColumn: () => c().deleteColumn().run(),
    deleteTable: () => c().deleteTable().run(),
    undo: () => c().undo().run(),
    redo: () => c().redo().run(),
    clear: () => c().unsetAllMarks().clearNodes().run()
  };
  const active = () => ({
    bold: editor.isActive("bold"), italic: editor.isActive("italic"), underline: editor.isActive("underline"),
    sup: editor.isActive("superscript"), sub: editor.isActive("subscript"),
    bulletList: editor.isActive("bulletList"), orderedList: editor.isActive("orderedList"),
    heading: [1, 2, 3, 4].find((n) => editor.isActive("heading", { level: n })) || 0,
    table: editor.isActive("table"), canUndo: editor.can().undo(), canRedo: editor.can().redo()
  });
  return {
    getHTML: () => editor.getHTML(),
    // Remplace le contenu et fixe la nouvelle ligne de base (état « non modifié »)
    setHTML(h) { editor.commands.setContent(h || "", { emitUpdate: false }); baseline = editor.getHTML(); },
    isDirty: () => editor.getHTML() !== baseline,
    focus: () => editor.commands.focus(),
    destroy: () => editor.destroy(),
    commands, active
  };
}

window.LetterEditor = { create };
