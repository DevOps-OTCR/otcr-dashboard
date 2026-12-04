import { Module } from '@nestjs/common';
import { MicrosoftGraphService } from './microsoft-graph.service';
import { PptxCommentWriterService } from './pptx-comment-writer.service';
import { PptxEditorService } from './pptx-editor.service';
import { PptxReaderService } from './pptx-reader.service';
import { PptxRendererService } from './pptx-renderer.service';

@Module({
  providers: [MicrosoftGraphService, PptxReaderService, PptxCommentWriterService, PptxRendererService, PptxEditorService],
  exports: [MicrosoftGraphService, PptxReaderService, PptxCommentWriterService, PptxRendererService, PptxEditorService],
})
export class PptxModule {}
