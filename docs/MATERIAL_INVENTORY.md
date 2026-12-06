# MATERIAL INVENTORY

- Generated at: `2026-12-02 18:31:06`
- Script: `scripts/inventory_materials.py`
- Python runtime: `/opt/anaconda3/bin/python3` (PyMuPDF: `1.28.0`, Pillow: `10.3.0`)
- Source policy: Read-only scan of `materials/`; original files unmodified.
- Path normalization note: macOS filesystem stores paths in NFD; table paths are normalized to NFC for readability.

## 1. Summary

- **Valid material files**: `76` (plus `7` system metadata files such as `.DS_Store` ignored)
- **Total size**: `72.15 MB`
- **PDF files**: `60` (`1232` total pages)
- **Raster image files**: `8`
- **Unreadable / errored files**: `0`
- **Exact content duplicate groups (SHA-256)**: `0`

### By Category

| Category | Count |
| --- | ---: |
| `dataset` | 5 |
| `final_exam` | 15 |
| `image` | 3 |
| `lab` | 19 |
| `lab_solution` | 6 |
| `midterm_exam` | 10 |
| `practice_mcq` | 3 |
| `slide` | 15 |

### By Media Type

| Media Type | Count |
| --- | ---: |
| `docx_text` | 1 |
| `image_raster` | 8 |
| `mssql_bak` | 1 |
| `pdf_mixed` | 21 |
| `pdf_scan` | 20 |
| `pdf_text` | 19 |
| `text_sql` | 2 |
| `text_txt` | 4 |

### By Processing Status

| Status | Count |
| --- | ---: |
| `inventoried_needs_hybrid_review` | 21 |
| `inventoried_needs_ocr` | 28 |
| `inventoried_pending_inspection` | 1 |
| `inventoried_text_ready` | 26 |

## 2. Duplicate Content Check (SHA-256)

No exact byte-for-byte duplicate files detected.

## 3. Unreadable / Errored Files

All valid material files opened cleanly without read errors.

## 4. Full Material Catalog

| # | Relative Path (NFC) | Category | Subcategory | Type | Pages (Text/ImgOnly) | Size | SHA-256 (12) | Status |
| ---: | --- | --- | --- | --- | --- | ---: | --- | --- |
| 1 | `materials/Tài liệu lab/Datasets/QuanLyBongDa.bak` | `dataset` | `lab_database_backup` | `mssql_bak` | SQL Server MTF backup (TAPE) | 2.61 MB | `8e76e7c43286` | `inventoried_pending_inspection` |
| 2 | `materials/Tài liệu lab/Hướng dẫn thực hành/Huongdanthuchanh_So1.pdf` | `lab` | `lab_guide` | `pdf_mixed` | 19 (17/2) | 1.79 MB | `eefc08f65583` | `inventoried_needs_hybrid_review` |
| 3 | `materials/Tài liệu lab/Hướng dẫn thực hành/Huongdanthuchanh_So2.pdf` | `lab` | `lab_guide` | `pdf_text` | 40 (40/0) | 1.46 MB | `2ab97baf87b1` | `inventoried_text_ready` |
| 4 | `materials/Tài liệu lab/Hướng dẫn thực hành/Huongdanthuchanh_So3.pdf` | `lab` | `lab_guide` | `pdf_text` | 9 (9/0) | 498.0 KB | `a9814eb133b0` | `inventoried_text_ready` |
| 5 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/Baitapthuchanh_So1 (1).pdf` | `lab` | `lab_exercise` | `pdf_text` | 8 (8/0) | 3.49 MB | `edea80088c90` | `inventoried_text_ready` |
| 6 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/Baitapthuchanh_So1.pdf` | `lab` | `lab_exercise` | `pdf_text` | 7 (7/0) | 772.8 KB | `e8ed8eba63b8` | `inventoried_text_ready` |
| 7 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/Baitapthuchanh_So2.pdf` | `lab` | `lab_exercise` | `pdf_text` | 2 (2/0) | 197.1 KB | `25ae9185fbfb` | `inventoried_text_ready` |
| 8 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/Baitapthuchanh_So3.pdf` | `lab` | `lab_exercise` | `pdf_text` | 3 (3/0) | 228.6 KB | `4b64c505d95d` | `inventoried_text_ready` |
| 9 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/Baitapthuchanh_So4.pdf` | `lab` | `lab_exercise` | `pdf_text` | 3 (3/0) | 70.0 KB | `da13c878c08c` | `inventoried_text_ready` |
| 10 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/CSDL lab02 (1).pdf` | `lab` | `lab_exercise` | `pdf_text` | 2 (2/0) | 73.1 KB | `f7ef56a160de` | `inventoried_text_ready` |
| 11 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/CSDL lab03 (1).pdf` | `lab` | `lab_exercise` | `pdf_text` | 2 (2/0) | 91.8 KB | `fd90cefb1c7c` | `inventoried_text_ready` |
| 12 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/IT3090_Lab2 (1).pdf` | `lab` | `lab_slide` | `pdf_mixed` | 13 (12/1) | 1.54 MB | `4e891b4dc3d5` | `inventoried_needs_hybrid_review` |
| 13 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/IT3090_Lab3 (1).pdf` | `lab` | `lab_slide` | `pdf_mixed` | 12 (11/1) | 1.31 MB | `9a637b06e850` | `inventoried_needs_hybrid_review` |
| 14 | `materials/Tài liệu lab/Đề bài các buổi lab trên lớp/IT3090_Lab4.pdf` | `lab` | `lab_slide` | `pdf_mixed` | 29 (28/1) | 1.54 MB | `f17a60f5f19f` | `inventoried_needs_hybrid_review` |
| 15 | `materials/Tài liệu lab/Đề thi Cki lab/3f3b3915-9890-4616-b4e4-5be1c455c4fc.jpeg` | `image` | `lab_exam_image` | `image_raster` | 899x1920 (JPEG) | 124.9 KB | `56d2de6d2d7f` | `inventoried_needs_ocr` |
| 16 | `materials/Tài liệu lab/Đề thi Cki lab/4aed0b71-288e-4d91-8423-fe3c6442066e.jpeg` | `image` | `lab_exam_image` | `image_raster` | 899x1920 (JPEG) | 115.3 KB | `95b935920443` | `inventoried_needs_ocr` |
| 17 | `materials/Tài liệu lab/Đề thi Cki lab/Database - thi thực hành kì 20202.pdf` | `lab` | `lab_final_exam` | `pdf_text` | 4 (4/0) | 625.1 KB | `4be516f68cf2` | `inventoried_text_ready` |
| 18 | `materials/Tài liệu lab/Đề thi Cki lab/Database - thi thực hành kì 20211.pdf` | `lab` | `lab_final_exam` | `pdf_text` | 4 (4/0) | 574.2 KB | `b3f8c3596a73` | `inventoried_text_ready` |
| 19 | `materials/Tài liệu lab/Đề thi Cki lab/Database - thi thực hành kì 20212.pdf` | `lab` | `lab_final_exam` | `pdf_scan` | 6 (0/6) | 1.67 MB | `cab56ceb56a3` | `inventoried_needs_ocr` |
| 20 | `materials/Tài liệu lab/Đề thi Cki lab/Database - thi thực hành kì 20242.pdf` | `lab` | `lab_final_exam` | `pdf_scan` | 4 (0/4) | 2.22 MB | `2a78a9be9608` | `inventoried_needs_ocr` |
| 21 | `materials/Tài liệu lab/Đề thi Cki lab/Database - thi thực hành kì 20252.pdf` | `lab` | `lab_final_exam` | `pdf_text` | 5 (5/0) | 245.1 KB | `1e0a647fd57c` | `inventoried_text_ready` |
| 22 | `materials/Tài liệu lab/Đề thi Cki lab/Database Lab - giữa kì 20251.jpg` | `image` | `lab_midterm_image` | `image_raster` | 1080x1920 (JPEG) | 109.9 KB | `ee470335793f` | `inventoried_needs_ocr` |
| 23 | `materials/Tài liệu lab/Đề thi Cki lab/Database Lab - giữa kì 20252.pdf` | `midterm_exam` | `lab_midterm` | `pdf_scan` | 2 (0/2) | 210.4 KB | `b14d0aa4d0dc` | `inventoried_needs_ocr` |
| 24 | `materials/Tài liệu lab/Đề thi Cki lab/Database Lab - giữa kì 20261.pdf` | `midterm_exam` | `lab_midterm` | `pdf_scan` | 6 (0/6) | 971.1 KB | `118a61917541` | `inventoried_needs_ocr` |
| 25 | `materials/Tài liệu lab/Đề thi Cki lab/Exam_Grade_easy.pdf` | `lab` | `lab_final_exam` | `pdf_text` | 2 (2/0) | 245.5 KB | `59b44267715c` | `inventoried_text_ready` |
| 26 | `materials/Tài liệu lab/Đề thi Cki lab/QLBongDa.pdf` | `dataset` | `lab_schema_dataset` | `pdf_mixed` | 3 (2/1) | 181.8 KB | `753e29e8da98` | `inventoried_needs_hybrid_review` |
| 27 | `materials/Tài liệu lab/Đề thi Cki lab/QLDA.pdf` | `dataset` | `lab_schema_dataset` | `pdf_text` | 2 (2/0) | 187.5 KB | `267a3464b3e4` | `inventoried_text_ready` |
| 28 | `materials/Tài liệu lab/Đề thi Cki lab/QLKhachHang.pdf` | `dataset` | `lab_schema_dataset` | `pdf_scan` | 2 (0/2) | 212.2 KB | `ba6abd72d615` | `inventoried_needs_ocr` |
| 29 | `materials/Tài liệu lab/Đề thi Cki lab/QLPhiCo.pdf` | `dataset` | `lab_schema_dataset` | `pdf_scan` | 2 (0/2) | 480.2 KB | `7e8949484874` | `inventoried_needs_ocr` |
| 30 | `materials/Tài liệu lab/Đáp án tham khảo/Dapanthamkhao1.sql` | `lab_solution` | `lab_reference_solution` | `text_sql` | 348 lines | 16.0 KB | `8fc4572995ea` | `inventoried_text_ready` |
| 31 | `materials/Tài liệu lab/Đáp án tham khảo/Dapanthamkhao2.sql` | `lab_solution` | `lab_reference_solution` | `text_sql` | 461 lines | 16.9 KB | `782779ba1e90` | `inventoried_text_ready` |
| 32 | `materials/Tài liệu lab/Đáp án tham khảo/Key Lab CSDL - TVH 20202/lab1.txt` | `lab_solution` | `lab_reference_solution` | `text_txt` | 223 lines | 7.9 KB | `1fa3a3c9d56f` | `inventoried_text_ready` |
| 33 | `materials/Tài liệu lab/Đáp án tham khảo/Key Lab CSDL - TVH 20202/lab2.txt` | `lab_solution` | `lab_reference_solution` | `text_txt` | 160 lines | 6.6 KB | `35b73b91feef` | `inventoried_text_ready` |
| 34 | `materials/Tài liệu lab/Đáp án tham khảo/Key Lab CSDL - TVH 20202/lab3.txt` | `lab_solution` | `lab_reference_solution` | `text_txt` | 311 lines | 11.9 KB | `16eefac53391` | `inventoried_text_ready` |
| 35 | `materials/Tài liệu lab/Đáp án tham khảo/Key Lab CSDL - TVH 20202/lab4.txt` | `lab_solution` | `lab_reference_solution` | `text_txt` | 1076 lines | 26.5 KB | `448227502207` | `inventoried_text_ready` |
| 36 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/Slide thầy khang lý thuyết/Co so du lieu C1-2.pdf` | `slide` | `slide_thay_khang` | `pdf_mixed` | 75 (72/2) | 1.29 MB | `902e4e0c0de6` | `inventoried_needs_hybrid_review` |
| 37 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/Slide thầy khang lý thuyết/Co so du lieu C3.pdf` | `slide` | `slide_thay_khang` | `pdf_mixed` | 71 (67/2) | 1.26 MB | `28da44531158` | `inventoried_needs_hybrid_review` |
| 38 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/Slide thầy khang lý thuyết/Co so du lieu C4.pdf` | `slide` | `slide_thay_khang` | `pdf_mixed` | 55 (50/3) | 851.0 KB | `9db3b0f47b65` | `inventoried_needs_hybrid_review` |
| 39 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/Slide thầy khang lý thuyết/Co so du lieu C5-6.pdf` | `slide` | `slide_thay_khang` | `pdf_mixed` | 99 (87/9) | 1.37 MB | `1c4454d0d01c` | `inventoried_needs_hybrid_review` |
| 40 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/01_02_Introduction_RDB.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 55 (50/5) | 2.17 MB | `7067885e7d6a` | `inventoried_needs_hybrid_review` |
| 41 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/03_Relational_Algebra.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 32 (29/3) | 1.73 MB | `427ce836c184` | `inventoried_needs_hybrid_review` |
| 42 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/04_structured_query_language.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 49 (47/2) | 2.03 MB | `f390e1702d38` | `inventoried_needs_hybrid_review` |
| 43 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/05_structured_query_language - part 2.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 61 (59/2) | 2.02 MB | `2c1ddfe05975` | `inventoried_needs_hybrid_review` |
| 44 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/06_entity_relationship_model.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 34 (31/3) | 1.13 MB | `1de884d6a057` | `inventoried_needs_hybrid_review` |
| 45 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/07_Functional_Dependency.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 35 (33/2) | 1.47 MB | `e851b6214c0a` | `inventoried_needs_hybrid_review` |
| 46 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/08_Normalization.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 29 (27/2) | 1.32 MB | `623bb8eb46d1` | `inventoried_needs_hybrid_review` |
| 47 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/10_storage_index.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 32 (30/2) | 1.78 MB | `98d222efab79` | `inventoried_needs_hybrid_review` |
| 48 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/11_query_processing.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 36 (34/2) | 1.37 MB | `766938e33ad2` | `inventoried_needs_hybrid_review` |
| 49 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/13_Constraints_and_Triggers.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 38 (34/4) | 1.60 MB | `a4f859507e18` | `inventoried_needs_hybrid_review` |
| 50 | `materials/Tài liệu lý thuyết/Slide Lý thuyết/it3090(e)_15 slide hust/13_Security.pdf` | `slide` | `slide_it3090_hust` | `pdf_mixed` | 20 (17/3) | 1.12 MB | `469d4f167fbd` | `inventoried_needs_hybrid_review` |
| 51 | `materials/Tài liệu lý thuyết/Tài liệu trắc nghiệm tham khảo/co-so-du-lieu_nguyen-hong-phuong_trac-nghiem-csdl - [cuuduongthancong.com].docx` | `practice_mcq` | `online_mcq_collection` | `docx_text` | 1591 paras | 99.8 KB | `30fea6f1cbaa` | `inventoried_text_ready` |
| 52 | `materials/Tài liệu lý thuyết/Tài liệu trắc nghiệm tham khảo/co-so-du-lieu_nguyen-hong-phuong_trac-nghiem-csdl - [cuuduongthancong.com].pdf` | `practice_mcq` | `online_mcq_collection` | `pdf_text` | 53 (53/0) | 204.7 KB | `42f2ec662083` | `inventoried_text_ready` |
| 53 | `materials/Tài liệu lý thuyết/Tài liệu trắc nghiệm tham khảo/on-tn-loan.pdf` | `practice_mcq` | `online_mcq_collection` | `pdf_text` | 14 (14/0) | 232.7 KB | `ee5d215cd6f9` | `inventoried_text_ready` |
| 54 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20191.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 13 (0/13) | 1.59 MB | `0be6d9fe9fe8` | `inventoried_needs_ocr` |
| 55 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20192.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 13 (0/13) | 693.8 KB | `7033246d93a5` | `inventoried_needs_ocr` |
| 56 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20202.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 22 (0/22) | 2.12 MB | `4b1a253e3952` | `inventoried_needs_ocr` |
| 57 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20222.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 2 (0/2) | 83.5 KB | `c6dbc220bc9c` | `inventoried_needs_ocr` |
| 58 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20231.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 63 (0/63) | 2.42 MB | `988ad5d87003` | `inventoried_needs_ocr` |
| 59 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20232.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 32 (0/32) | 4.51 MB | `29b903d78351` | `inventoried_needs_ocr` |
| 60 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20241.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 45 (0/45) | 723.9 KB | `92a46291d90f` | `inventoried_needs_ocr` |
| 61 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20251.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 7 (0/7) | 2.54 MB | `dc5793d3717f` | `inventoried_needs_ocr` |
| 62 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Database - cuối kì 20252.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 6 (0/6) | 1.08 MB | `4eb3ba2c85b9` | `inventoried_needs_ocr` |
| 63 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/Moodle-CK.pdf` | `final_exam` | `theory_final` | `pdf_scan` | 13 (0/13) | 2.14 MB | `6be203f23406` | `inventoried_needs_ocr` |
| 64 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/co-so-du-lieu_nguyen-hong-phuong_decsdl-k56-v1 - [cuuduongthancong.com].pdf` | `final_exam` | `theory_final` | `pdf_text` | 1 (1/0) | 109.6 KB | `3f94aaadca30` | `inventoried_text_ready` |
| 65 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/co-so-du-lieu_nguyen-hong-phuong_dethicsdl_k53_chinhquy - [cuuduongthancong.com].pdf` | `final_exam` | `theory_final` | `pdf_text` | 1 (1/0) | 138.8 KB | `1dc106a7090f` | `inventoried_text_ready` |
| 66 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/cuoi-ki-k55-(1).jpg.jpg` | `final_exam` | `theory_final_image` | `image_raster` | 600x803 (JPEG) | 126.7 KB | `e23746c5c7c6` | `inventoried_needs_ocr` |
| 67 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/cuoi-ki-k55-(2).jpg.jpg` | `final_exam` | `theory_final_image` | `image_raster` | 600x746 (JPEG) | 117.5 KB | `1cd03ed26ec9` | `inventoried_needs_ocr` |
| 68 | `materials/Tài liệu lý thuyết/Đề cuối kì lý thuyết/dethi_csdl_k55_cuoiky.pdf-0.jpg` | `final_exam` | `theory_final_image` | `image_raster` | 600x803 (JPEG) | 92.2 KB | `3da4625c4132` | `inventoried_needs_ocr` |
| 69 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/Database - giữa kì cô Kim Anh.pdf` | `midterm_exam` | `theory_midterm` | `pdf_scan` | 6 (0/6) | 1.12 MB | `5238c1fd6742` | `inventoried_needs_ocr` |
| 70 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/Database - giữa kì cô Oanh.pdf` | `midterm_exam` | `theory_midterm` | `pdf_scan` | 5 (0/5) | 1.44 MB | `4ccc583e8e85` | `inventoried_needs_ocr` |
| 71 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/Database - giữa kì cô Trinh.pdf` | `midterm_exam` | `theory_midterm` | `pdf_scan` | 8 (0/8) | 1.32 MB | `f2da328884c1` | `inventoried_needs_ocr` |
| 72 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/Database - giữa kì thầy Khang.pdf` | `midterm_exam` | `theory_midterm` | `pdf_scan` | 8 (0/8) | 1.29 MB | `ed9e0a7237bd` | `inventoried_needs_ocr` |
| 73 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/Database - giữa kì thầy Phương.pdf` | `midterm_exam` | `theory_midterm` | `pdf_mixed` | 6 (3/3) | 1.06 MB | `eda5d73bfbd8` | `inventoried_needs_hybrid_review` |
| 74 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/IMG_7138.JPG` | `midterm_exam` | `theory_midterm_image` | `image_raster` | 720x960 (JPEG) | 80.3 KB | `a1a543adae21` | `inventoried_needs_ocr` |
| 75 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/co-so-du-lieu_nguyen-hong-phuong_gk20171 - [cuuduongthancong.com].pdf` | `midterm_exam` | `theory_midterm` | `pdf_text` | 2 (2/0) | 498.1 KB | `d9fda9f6d565` | `inventoried_text_ready` |
| 76 | `materials/Tài liệu lý thuyết/Đề gki lý thuyết/dethi_csdl_k55_giuaky.pdf-0.jpg` | `midterm_exam` | `theory_midterm_image` | `image_raster` | 720x960 (JPEG) | 114.7 KB | `86b6dc440db5` | `inventoried_needs_ocr` |

## 5. Ignored OS Metadata Files

- `materials/.DS_Store`
- `materials/Tài liệu lab/.DS_Store`
- `materials/Tài liệu lab/Đề thi Cki lab/.DS_Store`
- `materials/Tài liệu lý thuyết/.DS_Store`
- `materials/Tài liệu lý thuyết/Slide Lý thuyết/.DS_Store`
- `materials/Tài liệu lý thuyết/Slide Lý thuyết/Slide thầy khang lý thuyết/.DS_Store`
- `materials/Tài liệu lý thuyết/Đề gki lý thuyết/.DS_Store`
