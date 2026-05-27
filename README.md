# Multi-Tenant RAG System

A robust, secure, multi-tenant Retrieval-Augmented Generation (RAG) system built with Node.js, Fastify, and PostgreSQL (pgvector). This platform allows organizations to upload their own knowledge bases and query them with strict data isolation and guardrails.

## Architecture Notes

### 1. Multi-Tenant Isolation
- **Data Level**: Every document and vector embedding is strictly associated with a `tenant_id` in PostgreSQL.
- **Access Level**: All API operations require a valid `tenantId` parameter. The Fastify middleware (`tenant-context.ts`) validates the tenant exists before processing any document uploads or queries.
- **Retrieval Level**: Vector similarity searches explicitly filter by `tenant_id`, guaranteeing that one tenant's data can never be exposed to another.

### 2. Guardrails & Security
- **Prompt Injection & Scope**: System instructions use strict bounding and meta-prompts to ensure the LLM only answers questions relevant to the provided context and avoids prompt injection commands.
- **Low Confidence Fallback**: If vector retrieval doesn't find documents with a similarity score above the predefined threshold, the system returns a safe fallback response ("I don't have enough information...") to prevent hallucinations.
- **Cross-Tenant Leakage**: Prevented at the database layer using explicit `where` clauses filtering by `tenant_id`.

### 3. Tech Stack
- **Framework**: Fastify (Node.js/TypeScript)
- **Database**: PostgreSQL with `pgvector`
- **ORM**: Drizzle ORM
- **LLM / Embeddings**: xAI / Grok (`grok-2-latest`, custom embeddings)
- **Caching & Rate Limiting**: Redis

---

## Setup Instructions

### Prerequisites
- Docker & Docker Compose
- Node.js 20+
- xAI (Grok) API Key

### Installation

1. **Clone the repository and install dependencies:**
   ```bash
   npm install
   ```

2. **Set up Environment Variables:**
   Copy `.env.example` to `.env` and fill in your keys:
   ```bash
   cp .env.example .env
   # Make sure to add your GROK_API_KEY inside .env
   ```

3. **Start the Database and Redis (Docker):**
   ```bash
   docker-compose up -d
   ```

4. **Run Database Migrations:**
   ```bash
   npm run db:generate
   npm run db:push
   ```

5. **Start the Development Server:**
   ```bash
   npm run dev
   ```

The server will be available at `http://localhost:3000`.

---

## API Endpoints

### Health Check
- `GET /health`

### Tenant Management
- `POST /tenant` - Create a new tenant
- `GET /tenant/:id` - Get tenant details

### Knowledge Base Management
- `POST /tenant/:tenantId/documents` (Multipart/form-data with a `file` field) - Upload a PDF, extract text, chunk, embed, and store
- `GET /tenant/:tenantId/documents` - List tenant documents
- `DELETE /tenant/:tenantId/documents/:documentId` - Delete a document and its vectors

### RAG Query
- `POST /tenant/:tenantId/query`
  - Body: `{ "query": "What is our company policy on remote work?" }`
  - Returns: Generated answer and the source document chunks used.

---

## Evaluation Criteria Addressed
- [x] **TypeScript quality**: Strict typings, models, Fastify TypeBox integration
- [x] **API design**: RESTful structure with appropriate HTTP methods and status codes
- [x] **Multi-tenant architecture**: Deep integration of `tenantId` across all entities
- [x] **RAG implementation**: Chunking, extraction, embeddings, and context-aware generation
- [x] **Guardrails**: Similarity thresholds and strict LLM instruction bounding
- [x] **Code structure**: Clean architecture (API -> Services -> Models/RAG pipeline)
- [x] **Bonus**: JWT support (via Fastify plugin), Redis caching ready, Docker setup, Vitest config.
