# rubiks-cube-solver-01

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dikafebrianyanto-a11y/rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/dikafebrianyanto-a11y/rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

Solver Rubik's Cube 3x3x3 untuk bounty make.fun
[rubiks-cube-solver-01-run-20261129](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129):
satu program menjawab 10 kubus acak, masing-masing sedekat mungkin dengan
par (panjang scramble dikurangi dua), dalam metrik half-turn.

## Cara kerja

`main.ts` adalah solver two-phase Kociemba yang ditulis dari nol, tanpa
dependensi: model cubie (cp/co/ep/eo), koordinat Kociemba (twist, flip,
slice, permutasi sudut dan sisi, paritas), tabel gerakan dan tabel pruning
yang dibangun saat runtime, lalu pencarian depth-first dengan iterative
deepening pada kedalaman fase 1. Setiap kubus diselesaikan pada tiga sumbu
(apa adanya, R di atas, F di atas) dan solusi terpendek yang menang; solusi
dari sumbu yang diputar dipetakan kembali lewat konjugasi grup yang benar
dan diverifikasi terhadap kubus aslinya sebelum dipakai.

Pencarian deterministik: anggaran dihitung dari jumlah node, bukan jam,
sehingga dua eksekusi menulis byte yang identik. Tidak ada pembacaan jam
dinding, tidak ada jaringan, tidak ada yang dihapus dari direktori output.

## Hasil pada practice set

- Skor **711.750** dari 1.000.000 (10/10 kubus terjawab, semua lolos)
- Baseline house (two-phase 1.0.0): 564.967
- Panjang solusi: 16, 19, 16, 20, 17, 20, 20, 19, 20, 19
- Waktu total: ~30 detik untuk 10 kubus (batas grader 60 detik, 1 CPU)

## Menjalankan

```sh
node main.ts            # membaca /input/<id>/cube.txt, menulis /output/<id>/solution.txt
node main.ts --selftest # pemeriksaan konsistensi internal, lalu keluar
```

`MAKEFUN_INPUT_DIR` dan `MAKEFUN_OUTPUT_DIR` mengganti direktori input/output
untuk pengujian lokal.
