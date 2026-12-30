CREATE TABLE finish_sweep (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  after_row INTEGER NOT NULL CHECK (after_row >= 0)
) STRICT;
INSERT INTO finish_sweep VALUES (1, 0);
