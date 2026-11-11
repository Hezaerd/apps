-- One secret calendar address per person. Apple Calendar cannot sign in, so the address is the key.
CREATE TABLE feeds (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE
);
