import type { Prisma } from "@prisma/client";
export async function lockOrder(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM orders WHERE id=${id}::uuid FOR UPDATE`;
  return tx.order.findUniqueOrThrow({ where: { id } });
}
