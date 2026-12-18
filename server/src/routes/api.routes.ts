import { Router } from 'express';
import { BoardController } from '../controllers/board.controller.js';
import { checkBoardId, onlyQuery } from '../http/guards.js';
import { sendProblem } from '../http/problem.js';

export function createApiRouter(boardController: BoardController): Router {
  const router = Router();
  const noQuery = onlyQuery();

  router.param('id', checkBoardId);

  router.get('/health', noQuery, (_req, res) => {
    res.json({ status: 'healthy', timestamp: new Date().toISOString() });
  });

  router.get('/boards', noQuery, boardController.list);
  router.post('/boards', noQuery, boardController.create);
  router.get('/boards/:id', noQuery, boardController.getById);
  router.get('/boards/:id/cards', noQuery, boardController.listCards);
  router.post('/boards/:id/cards', noQuery, boardController.createCard);
  router.get('/boards/:id/activity', onlyQuery('limit'), boardController.listActivity);
  router.get('/metrics', noQuery, boardController.getMetrics);

  // Unknown API paths answer in JSON instead of falling through to the client bundle.
  router.use((req, res) => {
    sendProblem(req, res, 404, 'Not found');
  });

  return router;
}
