import type { NextFunction, Request, Response } from 'express';
import { BoardService } from '../services/board.service.js';
import type { Delivery } from '../../../shared/hub.js';
import type { CreateBoardDto } from '../../../shared/types.js';
import { SyncError } from '../../../shared/validate.js';
import { exactBody } from '../http/guards.js';

/** Lets REST handlers push frames to WebSocket clients once the socket layer exists. */
export interface Publisher {
  publish: (deliveries: Delivery[]) => void;
}

/** Failures go to the one error handler in http/problem.ts, which decides what the client may see. */
export class BoardController {
  constructor(
    private service: BoardService,
    private publisher: Publisher
  ) {}

  list = (_req: Request, res: Response): void => {
    res.json({ success: true, data: this.service.listBoards() });
  };

  getById = (req: Request, res: Response, next: NextFunction): void => {
    try {
      res.json({ success: true, data: this.service.getBoard(req.params.id) });
    } catch (err) {
      next(err);
    }
  };

  create = (req: Request, res: Response, next: NextFunction): void => {
    try {
      const board = this.service.createBoard(exactBody(req, ['title', 'description']) as unknown as CreateBoardDto);
      res.status(201).json({ success: true, data: board });
    } catch (err) {
      next(err);
    }
  };

  listCards = (req: Request, res: Response, next: NextFunction): void => {
    try {
      res.json({ success: true, data: this.service.listCards(req.params.id) });
    } catch (err) {
      next(err);
    }
  };

  createCard = (req: Request, res: Response, next: NextFunction): void => {
    try {
      const { card, deliveries } = this.service.createCard(
        req.params.id,
        exactBody(req, ['title', 'content', 'column', 'updated_by']) as Parameters<BoardService['createCard']>[1]
      );
      this.publisher.publish(deliveries);
      res.status(201).json({ success: true, data: card });
    } catch (err) {
      next(err);
    }
  };

  listActivity = (req: Request, res: Response, next: NextFunction): void => {
    try {
      const rawLimit = req.query.limit;
      if (rawLimit !== undefined && (typeof rawLimit !== 'string' || !/^[1-9]\d*$/.test(rawLimit))) {
        throw new SyncError('limit must be an integer from 1 to 100');
      }
      const limit = rawLimit === undefined ? undefined : Number(rawLimit);
      if (limit !== undefined && limit > 100) throw new SyncError('limit must be an integer from 1 to 100');
      res.json({ success: true, data: this.service.listActivity(req.params.id, limit) });
    } catch (err) {
      next(err);
    }
  };

  getMetrics = (_req: Request, res: Response): void => {
    res.json({ success: true, data: this.service.getMetrics() });
  };
}
