import type { FastifyPluginAsync } from "fastify";
import { reviewRequestSchema, valueParamsSchema, type ReviewResponse } from "@extractor/contracts";
import type { PrismaClient } from "@extractor/db";
import { addReview } from "../reviews.js";

export const valueRoutes: FastifyPluginAsync<{ prisma: PrismaClient }> = async (app, { prisma }) => {
  // Appends a review; never edits one. 409 if the value isn't on the current version.
  app.post("/values/:id/review", async (request, reply): Promise<ReviewResponse> => {
    const { id } = valueParamsSchema.parse(request.params);
    const input = reviewRequestSchema.parse(request.body);
    return reply.status(201).send({ review: await addReview(prisma, id, input) });
  });
};
