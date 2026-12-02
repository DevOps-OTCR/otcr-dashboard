import { Module } from '@nestjs/common';
import { FeatureFlagsModule } from '../feature-flags/feature-flags.module';
import { ProjectsModule } from '../projects/projects.module';
import { PptxEditService } from './pptx/pptx-edit.service';
import { PptxPreviewController } from './pptx/pptx-preview.controller';
import { PptxPreviewService } from './pptx/pptx-preview.service';
import { PptxSubmissionService } from './pptx/pptx-submission.service';
import { PptxModule } from './pptx/pptx.module';
import { AgentService } from './agent/agent.service';
import { ConversationStore } from './agent/conversation.store';
import { AgenticCmsController } from './agentic-cms.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { CmsReadAccessService } from './authorization/cms-read-access.service';
import { CmsReadService } from './reads/cms-read.service';
import { GoogleDocEditService } from './documents/google-doc-edit.service';
import { GoogleDocReviewService } from './documents/google-doc-review.service';
import { GoogleDocsClient } from './documents/google-docs.client';
import { ReadCursorService } from './reads/read-cursor.service';
import { McpController } from './mcp/mcp.controller';
import { McpServerService } from './mcp/mcp-server.service';
import { ChatController } from './chat/chat.controller';
import { modelClientProvider } from './model/model.provider';
import { TavilySearchClient } from './search/tavily-search.client';
import { SkillLibrary } from './skills/skill-library';
import { CmsReadTools } from './tools/cms-read.tools';
import { GoogleDocEditTools } from './tools/google-doc-edit.tools';
import { GoogleDocTools } from './tools/google-doc.tools';
import { LoadSkillTool } from './tools/load-skill.tool';
import { PptxEditTools } from './tools/pptx-edit.tools';
import { PptxReviewTools } from './tools/pptx-review.tools';
import { ToolRegistry } from './tools/tool-registry';
import { WebSearchTool } from './tools/web-search.tool';
import { WriteApprovals } from './tools/write-approvals';
import { ReviewsController } from './reviews/reviews.controller';
import { ReviewJobsService } from './reviews/review-jobs.service';

@Module({
  imports: [FeatureFlagsModule, PrismaModule, ProjectsModule, PptxModule],
  controllers: [AgenticCmsController, McpController, ChatController, PptxPreviewController, ReviewsController],
  providers: [
    CmsReadAccessService,
    CmsReadService,
    ReadCursorService,
    McpServerService,
    AgentService,
    ConversationStore,
    modelClientProvider,
    TavilySearchClient,
    SkillLibrary,
    ToolRegistry,
    WriteApprovals,
    WebSearchTool,
    LoadSkillTool,
    CmsReadTools,
    PptxSubmissionService,
    PptxPreviewService,
    PptxReviewTools,
    PptxEditService,
    PptxEditTools,
    GoogleDocTools,
    GoogleDocEditTools,
    GoogleDocEditService,
    GoogleDocsClient,
    GoogleDocReviewService,
    ReviewJobsService,
  ],
})
export class AgenticCmsModule {}
