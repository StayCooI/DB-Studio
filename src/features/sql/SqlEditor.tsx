import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import Editor, { loader, type OnMount } from '@monaco-editor/react';
import * as Monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { normalizeThemeMode, type ThemeMode } from '@/types/spec';

self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
loader.config({ monaco: Monaco });

export interface SqlEditorTable {
  name: string;
  columns: { name: string; type?: string }[];
}

interface SqlEditorProps {
  value: string;
  onChange: (value: string) => void;
  tables: SqlEditorTable[];
  theme: ThemeMode;
  schemaKey: string;
  onRun: () => void;
  runDisabled: boolean;
  readOnly?: boolean;
}

const keywords = [
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER JOIN', 'LEFT JOIN', 'RIGHT JOIN', 'CROSS JOIN',
  'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'CREATE', 'ALTER', 'INSERT INTO', 'UPDATE',
  'DELETE FROM', 'VIEW', 'PROCEDURE', 'TRIGGER', 'EXISTS', 'NOT EXISTS', 'CASE', 'WHEN',
  'THEN', 'ELSE', 'END', 'AS', 'ON', 'AND', 'OR', 'NOT', 'NULL', 'DISTINCT', 'UNION',
  'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'CONCAT', 'CONCAT_WS', 'SUBSTRING', 'SUBSTRING_INDEX',
  'LENGTH', 'CHAR_LENGTH', 'LOWER', 'UPPER', 'TRIM', 'REPLACE', 'NOW', 'CURDATE', 'DATE',
  'YEAR', 'MONTH', 'DAY', 'DATEDIFF', 'DATE_ADD', 'DATE_SUB', 'COALESCE', 'IFNULL',
  'DELIMITER', 'BEGIN', 'DECLARE', 'SET', 'SIGNAL', 'RETURN', 'IN', 'OUT', 'INOUT',
];

const snippets: { label: string; insertText: string; documentation: string }[] = [
  { label: 'CREATE TABLE', insertText: 'CREATE TABLE ${1:table_name} (\n\t${2:id} INT PRIMARY KEY,\n\t${3:column_name} ${4:VARCHAR(100)}\n);', documentation: 'Khung tạo bảng tổng quát' },
  { label: 'INSERT INTO', insertText: 'INSERT INTO ${1:table_name} (${2:column1}, ${3:column2})\nVALUES (${4:value1}, ${5:value2});', documentation: 'Khung chèn dữ liệu' },
  { label: 'SELECT JOIN', insertText: 'SELECT ${1:a.column_name}, ${2:b.column_name}\nFROM ${3:table_a} AS a\nJOIN ${4:table_b} AS b ON ${5:a.id = b.a_id}\nWHERE ${6:condition};', documentation: 'Khung truy vấn JOIN' },
  { label: 'GROUP BY HAVING', insertText: 'SELECT ${1:group_column}, ${2:COUNT(*)} AS ${3:total}\nFROM ${4:table_name}\nGROUP BY ${1:group_column}\nHAVING ${2:COUNT(*)} > ${5:1};', documentation: 'Khung gom nhóm và lọc nhóm' },
  { label: 'NOT EXISTS', insertText: 'SELECT ${1:t.*}\nFROM ${2:table_name} AS t\nWHERE NOT EXISTS (\n\tSELECT 1\n\tFROM ${3:other_table} AS x\n\tWHERE ${4:x.id = t.id}\n);', documentation: 'Khung truy vấn NOT EXISTS' },
  { label: 'CREATE VIEW', insertText: 'CREATE OR REPLACE VIEW ${1:view_name} AS\nSELECT ${2:columns}\nFROM ${3:table_name}\nWHERE ${4:condition};', documentation: 'Khung tạo view' },
  { label: 'CREATE PROCEDURE', insertText: 'DELIMITER //\nCREATE PROCEDURE ${1:procedure_name}(${2:IN p_id INT})\nBEGIN\n\t${3:SELECT p_id;}\nEND//\nDELIMITER ;', documentation: 'Khung tạo procedure với DELIMITER' },
  { label: 'CREATE TRIGGER', insertText: 'DELIMITER //\nCREATE TRIGGER ${1:trigger_name}\nBEFORE INSERT ON ${2:table_name}\nFOR EACH ROW\nBEGIN\n\t${3:SET NEW.column_name = NEW.column_name;}\nEND//\nDELIMITER ;', documentation: 'Khung tạo trigger với DELIMITER' },
];

const HEIGHT_PRESETS = [360, 520, 680] as const;
const MIN_EDITOR_HEIGHT = 240;
const MAX_EDITOR_HEIGHT = 760;

function clampEditorHeight(height: number): number {
  return Math.min(MAX_EDITOR_HEIGHT, Math.max(MIN_EDITOR_HEIGHT, Math.round(height)));
}

export function SqlEditor({ value, onChange, tables, theme, schemaKey, onRun, runDisabled, readOnly = false }: SqlEditorProps) {
  const monacoRef = useRef<typeof Monaco | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const [editor, setEditor] = useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const [wordWrap, setWordWrap] = useState(true);
  const [editorHeight, setEditorHeight] = useState<number>(360);
  const onRunRef = useRef(onRun);
  const runDisabledRef = useRef(runDisabled);
  onRunRef.current = onRun;
  runDisabledRef.current = runDisabled || readOnly;

  const configureEditor: OnMount = (instance, monaco) => {
    monacoRef.current = monaco;
    setEditor(instance);
    instance.addCommand(monaco.KeyCode.Enter | monaco.KeyMod.Shift, () => {
      instance.trigger('keyboard', 'type', { text: '\n' });
    });
    if (!monaco.languages.getLanguages().some((item: { id: string }) => item.id === 'mysql')) {
      monaco.languages.register({ id: 'mysql', extensions: ['.sql'], aliases: ['MySQL'] });
      monaco.languages.setMonarchTokensProvider('mysql', {
        defaultToken: '', ignoreCase: true,
        tokenizer: { root: [
          [/--.*$/, 'comment'], [/#.*$/, 'comment'], [/\/\*/, 'comment', '@comment'],
          [/'([^']|'')*'/, 'string'], [/"([^"]|"")*"/, 'string'], [/`[^`]*`/, 'identifier'],
          [/\b(?:SELECT|FROM|WHERE|JOIN|INNER|LEFT|RIGHT|OUTER|CROSS|ON|AS|GROUP|BY|HAVING|ORDER|LIMIT|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|ALTER|TABLE|VIEW|PROCEDURE|TRIGGER|EXISTS|NOT|CASE|WHEN|THEN|ELSE|END|AND|OR|NULL|IS|IN|BETWEEN|DISTINCT|UNION|ALL|DELIMITER|BEGIN|DECLARE|SIGNAL|RETURN|PRIMARY|KEY|FOREIGN|REFERENCES|CONSTRAINT|CHECK|UNIQUE|INDEX|INT|INTEGER|VARCHAR|CHAR|DATE|DATETIME|DECIMAL|BOOLEAN|DEFAULT|AUTO_INCREMENT|CASCADE|BEFORE|AFTER|EACH|ROW|NEW|OLD)\b/i, 'keyword'],
          [/\b(?:COUNT|SUM|AVG|MIN|MAX|CONCAT|CONCAT_WS|SUBSTRING|SUBSTRING_INDEX|LENGTH|CHAR_LENGTH|LOWER|UPPER|TRIM|REPLACE|NOW|CURDATE|CURTIME|YEAR|MONTH|DAY|DATEDIFF|DATE_ADD|DATE_SUB|COALESCE|IFNULL|ROUND|ABS)\b/i, 'predefined'],
          [/\b\d+(?:\.\d+)?\b/, 'number'], [/[[\](){}]/, '@brackets'], [/[,;.]/, 'delimiter'],
        ], comment: [[/[^/*]+/, 'comment'], [/\*\//, 'comment', '@pop'], [/[/]/, 'comment'], [/[*]/, 'comment']] },
      });
    }
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      if (!runDisabledRef.current) onRunRef.current();
    });
    instance.addAction({
      id: 'db-studio.toggle-word-wrap', label: 'Toggle Word Wrap', keybindings: [],
      run: (activeEditor) => {
        setWordWrap((current) => {
          activeEditor.updateOptions({ wordWrap: current ? 'off' : 'on' });
          return !current;
        });
      },
    });
  };

  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco || !editor) return;
    const normalizedTheme = normalizeThemeMode(theme);
    monaco.editor.defineTheme('db-studio-ivory', {
      base: 'vs', inherit: true, rules: [], colors: {
        'editor.background': '#FAF9F6', 'editorGutter.background': '#FAF9F6',
        'editorLineNumber.foreground': '#9A968D', 'editorLineNumber.activeForeground': '#413F3A',
      },
    });
    monaco.editor.defineTheme('db-studio-ivory-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'keyword', foreground: '80B69B', fontStyle: 'bold' },
        { token: 'predefined', foreground: '9EC5B8' },
        { token: 'string', foreground: 'A7D49B' },
        { token: 'number', foreground: 'E8C170' },
        { token: 'comment', foreground: '7D8C82', fontStyle: 'italic' },
      ],
      colors: {
        'editor.background': '#181B19',
        'editor.foreground': '#EDF0EB',
        'editorGutter.background': '#1C1F1D',
        'editorLineNumber.foreground': '#869189',
        'editorLineNumber.activeForeground': '#EDF0EB',
        'editor.selectionBackground': '#293E33',
        'editor.inactiveSelectionBackground': '#22352B',
        'editorCursor.foreground': '#80B69B',
        'editor.lineHighlightBackground': '#202421',
      },
    });
    monaco.editor.setTheme(normalizedTheme === 'ivory' ? 'db-studio-ivory' : 'db-studio-ivory-dark');
  }, [editor, theme]);

  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    const language = monaco.languages.getLanguages().some((item) => item.id === 'mysql') ? 'mysql' : 'sql';
    const provider = monaco.languages.registerCompletionItemProvider(language, {
      triggerCharacters: ['.', '`'],
      provideCompletionItems: (model, position) => {
        if (model !== editor?.getModel()) return { suggestions: [] };
        const word = model.getWordUntilPosition(position);
        const range: Monaco.IRange = {
          startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
          startColumn: word.startColumn, endColumn: word.endColumn,
        };
        const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        const aliasMatches = [...model.getValue().matchAll(/\b(?:FROM|JOIN)\s+`?([\w]+)`?(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi)];
        const aliasMap = new Map<string, SqlEditorTable>();
        for (const match of aliasMatches) {
          const table = tables.find((item) => item.name.toLowerCase() === match[1].toLowerCase());
          if (table) aliasMap.set((match[2] ?? match[1]).toLowerCase(), table);
        }
        const qualifier = line.match(/(?:`?([\w]+)`?)\.([\w`]*)$/)?.[1];
        const qualifiedTable = qualifier ? aliasMap.get(qualifier.toLowerCase()) ?? tables.find((item) => item.name.toLowerCase() === qualifier.toLowerCase()) : undefined;
        const afterFrom = /\b(?:FROM|JOIN)\s+`?[\w]*$/i.test(line);
        const suggestions: Monaco.languages.CompletionItem[] = [];
        const add = (label: string, kind: Monaco.languages.CompletionItemKind, insertText = label, detail?: string) => {
          suggestions.push({ label, kind, insertText, detail, range, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet });
        };
        if (qualifiedTable) {
          qualifiedTable.columns.forEach((column) => add(column.name, monaco.languages.CompletionItemKind.Field, column.name, column.type));
        } else if (afterFrom) {
          tables.forEach((table) => add(table.name, monaco.languages.CompletionItemKind.Class, table.name, 'Bảng / view'));
        } else {
          keywords.forEach((keyword) => add(keyword, monaco.languages.CompletionItemKind.Keyword));
          if (/\b(?:SELECT|WHERE|ON|BY|,|SET)\s*[^;]*$/i.test(line)) {
            tables.forEach((table) => table.columns.forEach((column) => add(column.name, monaco.languages.CompletionItemKind.Field, column.name, `${table.name} · ${column.type ?? 'cột'}`)));
          }
          snippets.forEach((snippet) => suggestions.push({
            label: snippet.label, kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: snippet.insertText, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            documentation: snippet.documentation, range,
          }));
        }
        return { suggestions };
      },
    });
    return () => provider.dispose();
  }, [schemaKey, editor, tables]);

  useEffect(() => {
    if (!editor) return;
    const observer = new ResizeObserver(() => editor.layout());
    const wrapper = wrapperRef.current;
    const node = editor.getDomNode();
    if (wrapper) observer.observe(wrapper);
    if (node && node !== wrapper) observer.observe(node);
    return () => observer.disconnect();
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const frameId = requestAnimationFrame(() => editor.layout());
    return () => cancelAnimationFrame(frameId);
  }, [editor, editorHeight]);

  const nextPresetHeight = HEIGHT_PRESETS.find((preset) => preset > editorHeight) ?? HEIGHT_PRESETS[0];

  const handleCycleHeight = () => {
    setEditorHeight(nextPresetHeight);
  };

  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = editorHeight;
    event.currentTarget.setPointerCapture?.(event.pointerId);

    const onPointerMove = (moveEvent: PointerEvent) => {
      setEditorHeight(clampEditorHeight(startHeight + (moveEvent.clientY - startY)));
      editor?.layout();
    };

    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      editor?.layout();
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  const handleResizeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setEditorHeight((prev) => clampEditorHeight(prev - 24));
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setEditorHeight((prev) => clampEditorHeight(prev + 24));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setEditorHeight(MIN_EDITOR_HEIGHT);
    } else if (event.key === 'End') {
      event.preventDefault();
      setEditorHeight(MAX_EDITOR_HEIGHT);
    }
  };

  return (
    <div ref={wrapperRef} className="sql-monaco-editor" aria-label="SQL editor" data-theme={theme}>
      <div className="sql-editor-tools">
        <span>Monaco · MySQL</span>
        <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={handleCycleHeight}
            aria-label={`Đổi chiều cao trình soạn thảo SQL (hiện ${editorHeight}px, nhấn để chuyển ${nextPresetHeight}px)`}
            title="Chuyển nhanh chiều cao trình soạn thảo (360px / 520px / 680px)"
          >
            Cao {editorHeight}px → {nextPresetHeight}px
          </button>
          <button
            type="button"
            onClick={() => {
              setWordWrap((current) => {
                editor?.updateOptions({ wordWrap: current ? 'off' : 'on' });
                return !current;
              });
            }}
            aria-pressed={wordWrap}
            title="Bật hoặc tắt tự xuống dòng"
          >
            Wrap {wordWrap ? 'On' : 'Off'}
          </button>
        </div>
      </div>
      <Editor
        height={`${editorHeight}px`}
        language="mysql"
        theme={normalizeThemeMode(theme) === 'ivory' ? 'db-studio-ivory' : 'db-studio-ivory-dark'}
        value={value}
        onChange={(next) => onChange(next ?? '')}
        onMount={configureEditor}
        options={{
          automaticLayout: true,
          minimap: { enabled: false },
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 13,
          lineHeight: 21,
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
          scrollbar: {
            alwaysConsumeMouseWheel: false,
            vertical: 'visible',
            horizontal: 'auto',
            verticalScrollbarSize: 12,
            horizontalScrollbarSize: 12,
            useShadows: false,
            handleMouseWheel: true,
          },
          wordWrap: wordWrap ? 'on' : 'off',
          tabSize: 2,
          insertSpaces: true,
          autoIndent: 'full',
          bracketPairColorization: { enabled: true },
          matchBrackets: 'always',
          suggestOnTriggerCharacters: true,
          quickSuggestions: true,
          folding: true,
          padding: { top: 12, bottom: 12 },
          accessibilitySupport: 'auto',
          readOnly,
        }}
      />
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Kéo để thay đổi chiều cao trình soạn thảo SQL"
        aria-valuemin={MIN_EDITOR_HEIGHT}
        aria-valuemax={MAX_EDITOR_HEIGHT}
        aria-valuenow={editorHeight}
        tabIndex={0}
        className="sql-editor-resize-handle"
        onPointerDown={handleResizePointerDown}
        onKeyDown={handleResizeKeyDown}
        title="Kéo lên/xuống hoặc dùng phím mũi tên để điều chỉnh chiều cao trình soạn thảo"
      >
        <span className="sql-editor-resize-handle__grip" aria-hidden="true" />
      </div>
    </div>
  );
}
