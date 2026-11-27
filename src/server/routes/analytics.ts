import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import type { Services } from '../services';
import { staff } from '../http';
import { computeMetrics, diversityAggregate } from '../domain/analytics';
import { explainMetrics } from '../agents/analyticsAgent';
import { loadRequisition } from '../domain/access';

export const analyticsRoutes = (s: Services): FastifyPluginAsync => async (app) => {
  const Q = z.object({ requisition: z.string().uuid().optional() });
  app.get('/', async (req) => {
    const ctx = staff(req);
    const { requisition } = Q.parse(req.query);
    if (requisition) await loadRequisition(s.db, ctx, requisition);
    return computeMetrics(s, ctx, { requisitionId: requisition });
  });
  app.post('/explain', async (req) => {
    const ctx = staff(req);
    const { requisition } = Q.parse(req.body ?? {});
    return explainMetrics(s, ctx, requisition);
  });
  app.get('/diversity', async (req) => {
    const { requisition } = Q.parse(req.query);
    return diversityAggregate(s, staff(req), requisition);
  });
};
