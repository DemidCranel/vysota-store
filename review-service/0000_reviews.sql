CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product INTEGER NOT NULL,
  author TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  body TEXT NOT NULL,
  created INTEGER NOT NULL,
  owner TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX reviews_product_id ON reviews(product,id DESC);
