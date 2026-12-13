import type { DatabaseSync } from "node:sqlite";
import { getPostById, type Post } from "./posts.js";

export const getPost = (db: DatabaseSync, id: string): Post | null => getPostById(db, id);
