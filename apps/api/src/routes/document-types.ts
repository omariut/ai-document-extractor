import type { FastifyPluginAsync } from "fastify";
import type { DocumentTypesResponse } from "@extractor/contracts";
import { isDataType } from "@extractor/core";
import type { PrismaClient } from "@extractor/db";

export const documentTypeRoutes: FastifyPluginAsync<{ prisma: PrismaClient }> = async (
  app,
  { prisma },
) => {
  // Types and their active fields; a plain one-level include, so the ORM is fine here.
  app.get("/document-types", async (): Promise<DocumentTypesResponse> => {
    const types = await prisma.documentType.findMany({
      orderBy: { key: "asc" },
      include: { fields: { where: { deprecatedAt: null }, orderBy: { position: "asc" } } },
    });
    return {
      items: types.map((t) => ({
        key: t.key,
        name: t.name,
        description: t.description,
        fields: t.fields.map((f) => {
          // data_type is zod-checked at seed; guard so a bad row fails loudly, not silently.
          if (!isDataType(f.dataType)) throw new Error(`field ${f.id}: bad data_type ${f.dataType}`);
          return {
            id: f.id,
            key: f.fieldKey,
            label: f.label,
            dataType: f.dataType,
            hint: f.hint,
            position: f.position,
          };
        }),
      })),
    };
  });
};
