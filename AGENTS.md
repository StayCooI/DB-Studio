# AGENTS.md — DB Studio Implementation Guide

Project: **DB Studio** (IT3090 / IT3290E — HUST Database Systems Exam Prep).
Lead Planner & Technical Reviewer: GPT. Product Owner: User.
Architecture & requirements live in [docs/SPEC.md](docs/SPEC.md). Current state lives in [docs/PROGRESS.md](docs/PROGRESS.md).

## 1. Working Rules & Scope Control
- Follow the active phase in `docs/SPEC.md` (`SPEC-10`). Do not jump ahead, expand scope, or add unrequested features (no Electron, Tauri, microservices, auth, paid AI APIs, or SQLite-as-MySQL mock in MVP).
- Read only the `SPEC-XX` sections needed for the current task. Do not duplicate `SPEC.md` into other files.
- Never modify, move, or delete original files in `materials/`. Store temporary extractions in `_extracted/` (gitignored).
- Never bundle `materials/` PDFs or raw images into static web assets (`public/`, `dist/`).

## 2. Context & Token Efficiency
- Use targeted searches (`rg`, `git`) and line-ranged reads instead of dumping full PDFs, large JSONs, or whole files.
- Use local Python scripts for inventory, extraction, and validation. For PDF inspection on this host, `/opt/anaconda3/bin/python3` has PyMuPDF (`fitz`) and Pillow preinstalled.
- Do not reinstall existing tools (`node`, `npm`, `mysql`, `rtk`, `serena`). Use Serena only if verified healthy; fall back to native tools without overhead.
- Keep documentation concise and avoid creating duplicate docs beyond the 4 core management docs (`AGENTS.md`, `docs/SPEC.md`, `docs/MATERIAL_INVENTORY.md`, `docs/PROGRESS.md`).

## 3. Data Quality & Metadata Integrity
- Question data lives separately from application code in small topic/source batches conforming to `SPEC-06` (`schemaVersion: 1`).
- Never fabricate metadata (`exam`, `year`, `shift`, `questionNumber`, `page`). Use `null` when genuinely unknown.
- Never trust raw OCR/text extraction blindly for formulas, ER diagrams, tables, or arrow notation (`→`). Visually verify rendered page images for scanned or mixed PDFs.
- Mark unreadable or ambiguous originals as `verification.status = "pending"` or `"rejected"`. Only `"verified"` items may enter the official practice bank.
- Synthetic questions must have distinct IDs, `source.isSynthetic = true`, and `source.derivedFrom` pointing to the source question/material ID.
- Chapter 4 answers must be verified independently by the FD Engine algorithm + unit tests.
- SQL answers (especially SQL Server-origin keys like `20252`) must be normalized to MySQL 8.4 and executed against real MySQL before marking `verified`.

## 4. Code Quality & Design Discipline
- Follow the **Ivory Studio + Obsidian Lab** design system (`SPEC-04`). No decorative gradients, glassmorphism, excessive cards/shadows, emoji icons, or generic AI dashboard chrome.
- Keep functions focused, avoid duplicated logic, and use local fonts (`Be Vietnam Pro`, `Lora`, `JetBrains Mono`) and `KaTeX`.
- Preserve unrelated code and comments; keep diffs minimal and phase-scoped.

## 5. Security & Sandbox Safety
- Never read, print, or commit credentials, API keys, tokens, or passwords.
- Local MySQL runner must NEVER execute student SQL as `root` or connect to user/system databases. Use a dedicated isolated sandbox database and least-privilege user with strict timeouts and reset capability (`SPEC-09`).

## 6. Testing & Verification
- Never claim a pass without running the relevant checks after final edits and observing actual output.
- Verify Chapter 4 FD Engine against `Co so du lieu C4.pdf` algorithms and `Database - giữa kì thầy Khang.pdf` (pages 4, 5, 8).
- Update `docs/PROGRESS.md` at the end of every phase or significant checkpoint.
