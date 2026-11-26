CREATE TABLE "dining_table_group_memberships" (
    "table_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    CONSTRAINT "dining_table_group_memberships_pkey" PRIMARY KEY ("table_id", "group_id"),
    CONSTRAINT "dining_table_group_memberships_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "dining_tables"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "dining_table_group_memberships_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "table_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "dining_table_group_memberships_group_id_idx" ON "dining_table_group_memberships"("group_id");
INSERT INTO "dining_table_group_memberships" ("table_id", "group_id")
SELECT "id", "group_id" FROM "dining_tables" WHERE "group_id" IS NOT NULL;
