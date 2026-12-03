-- CreateTable
CREATE TABLE "exchange_rate_history" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kind" TEXT NOT NULL,
    "sourceAt" DATETIME,
    "oficialBuy" REAL,
    "oficialSell" REAL,
    "blueBuy" REAL,
    "blueSell" REAL,
    "mode" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "rate" REAL,
    "userEmail" TEXT
);

-- CreateIndex
CREATE INDEX "exchange_rate_history_at_idx" ON "exchange_rate_history"("at");
