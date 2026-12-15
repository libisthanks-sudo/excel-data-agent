import { useRef, type JSX } from 'react';
import { UI_TEXT } from '../copy/zh-CN';

export interface FileUploaderProps {
  onFileSelected: (file: File) => void;
  disabled?: boolean;
}

/** 上传入口：点击选择或拖入单个 .xlsx / .xls 文件 */
export function FileUploader({ onFileSelected, disabled = false }: FileUploaderProps): JSX.Element {
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    onFileSelected(file);
  };

  return (
    <section className="upload-section" data-testid="upload-area">
      <div
        className="upload-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          if (disabled) return;
          handleFiles(e.dataTransfer.files);
        }}
      >
        <p className="upload-hint">{UI_TEXT.uploadHint}</p>
        <button
          type="button"
          className="primary-button"
          data-testid="upload-button"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
        >
          {UI_TEXT.uploadButton}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls"
          className="visually-hidden"
          data-testid="file-input"
          aria-label={UI_TEXT.uploadButton}
          onChange={(e) => {
            handleFiles(e.target.files);
            // 允许重新选择同一文件
            e.target.value = '';
          }}
        />
      </div>
    </section>
  );
}
