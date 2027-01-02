import type { FastifyInstance } from 'fastify';
import { imageGenerator, mediaReader } from '@pickle/core/media/index.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { mcpServerBrowser } from '@pickle/core/mcp/connectTask.js';
import { launcherUrlOf } from '@pickle/core/base/config.js';
import type { FeaturesResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { connectCatalogOn } from './connectCatalog.js';

export function registerFeatureRoutes(app: FastifyInstance, ctx: AppContext, env: NodeJS.ProcessEnv = process.env): void {
  const mcpUserServers = ctx.connect.enabled && !!ctx.vault && loadMcpSettings(env).user.enabled;
  // 문서는 작업에서 풀이기가 만든다(명세 18 §3). 만드는 도구가 올라갈 때까지는 없다고 한다.
  const features: FeaturesResponse = {
    documents: !!(env.EXTRACTOR_URL?.trim() && launcherUrlOf(env)),
    imageGeneration: imageGenerator(env) !== null,
    mediaReading: mediaReader(env) !== null,
    pickleLook: true,
    taskProgress: true,
    vaultForgotId: true,
    connectRequests: true,
    connectCatalog: connectCatalogOn(ctx),
    mcpUserServers,
    mcpServerBrowser: mcpUserServers && mcpServerBrowser(loadMcpSettings(env), env),
  };
  app.get('/v1/features', { preHandler: requireAuth(ctx) }, async () => features);
}
