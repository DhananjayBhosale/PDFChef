export interface PDFFile {
  id: string;
  file: File;
  name: string;
  size: number;
  /** Preview outputs from metered iOS jobs cannot be exported or handed to tools. */
  provenance?: 'imported' | 'retained' | 'preview';
  previewOnly?: boolean;
  previewUrl?: string;
  pageCount?: number;
}

export interface ProcessingStatus {
  isProcessing: boolean;
  progress: number; // 0 to 100
  message: string;
  error?: string;
}

export interface PDFMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  creator?: string;
  producer?: string;
  creationDate?: Date;
  modificationDate?: Date;
}
