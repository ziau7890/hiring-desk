import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services';
import { staff } from '../http';
import { assignedInterviews, interviewWorkspace, saveFeedback } from '../domain/feedback';

export const interviewerRoutes = (s: Services): FastifyPluginAsync => async (app) => {
  app.get('/interviews', async (req) => assignedInterviews(s, staff(req)));
  app.get('/interviews/:id', async (req) => interviewWorkspace(s, staff(req), (req.params as any).id));
  app.put('/interviews/:id/feedback', async (req) => saveFeedback(s, staff(req), (req.params as any).id, req.body));
};
