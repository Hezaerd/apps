use std::fs::{self, File};
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use super::*;

fn fixture_dir() -> &'static Path {
    Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/ocr"))
}

fn hard_fixtures() -> Vec<PathBuf> {
    let mut paths: Vec<_> = fs::read_dir(fixture_dir().join("hard"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "png"))
        .collect();
    paths.sort();
    paths
}

fn png(path: &Path) -> (Point, Vec<u8>) {
    let mut decoder = png::Decoder::new(BufReader::new(File::open(path).unwrap()));
    decoder.set_transformations(
        png::Transformations::normalize_to_color8() | png::Transformations::ALPHA,
    );
    let mut reader = decoder.read_info().unwrap();
    let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut pixels).unwrap();
    assert_eq!(info.color_type, png::ColorType::Rgba);
    ((info.width, info.height), pixels)
}

fn read(reader: &Reader, size: Point, rgba: Vec<u8>) -> Result<Vec<Line>, Error> {
    let (tx, rx) = mpsc::channel();
    reader.read(size, rgba, move |result| tx.send(result).unwrap());
    rx.recv_timeout(Duration::from_secs(120)).unwrap()
}

fn collapsed(text: &str) -> Vec<char> {
    text.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .collect()
}

fn errors(expected: &[char], actual: &[char]) -> usize {
    let mut row: Vec<_> = (0..=actual.len()).collect();
    for (i, want) in expected.iter().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, got) in actual.iter().enumerate() {
            let cost = (diagonal + usize::from(want != got))
                .min(row[j] + 1)
                .min(row[j + 1] + 1);
            diagonal = std::mem::replace(&mut row[j + 1], cost);
        }
    }
    row[actual.len()]
}

fn score(case: &Path, size: Point, lines: &[Line]) -> (usize, usize) {
    for line in lines {
        assert!(line.rect.min.0 < line.rect.max.0 && line.rect.max.0 <= size.0);
        assert!(line.rect.min.1 < line.rect.max.1 && line.rect.max.1 <= size.1);
    }
    let expected = fs::read_to_string(case.with_extension("txt")).unwrap();
    let expected = collapsed(&expected);
    (errors(&expected, &collapsed(&text(lines))), expected.len())
}

fn hard_set(reader: &Reader) {
    let (mut total, mut chars) = (0, 0);
    for case in hard_fixtures() {
        let (size, rgba) = png(&case);
        let lines = read(reader, size, rgba).unwrap();
        let (errors, count) = score(&case, size, &lines);
        eprintln!(
            "{} {errors}/{count}",
            case.file_stem().unwrap().to_string_lossy()
        );
        total += errors;
        chars += count;
    }
    eprintln!("OCR character errors {total}/{chars}");
    assert!(
        total <= 36,
        "OCR character errors {total}/{chars}, limit 36"
    );
}

#[test]
fn reads_the_hard_set() {
    let reader = Reader::shared();
    reader.warm();
    hard_set(&reader);
}

fn assert_fixture(name: &str, limit: usize) {
    let case = fixture_dir().join(name);
    let (size, rgba) = png(&case);
    let lines = read(&Reader::shared(), size, rgba).unwrap();
    let (errors, count) = score(&case, size, &lines);
    eprintln!("{name} {errors}/{count}");
    assert!(errors <= limit, "{name} {errors}/{count}, limit {limit}");
}

#[test]
fn reads_full_screen_code() {
    assert_fixture("full-1440-code11.png", 27);
}

#[test]
fn reads_mid_size_code() {
    assert_fixture("mid-1200-code10.png", 12);
}

#[test]
fn reads_tall_code() {
    assert_fixture("tall-700-code11.png", 26);
}

#[test]
fn reads_wide_code() {
    assert_fixture("wide-3440-code13.png", 5);
}

#[test]
fn reads_punctuation_between_code_fragments() {
    assert_fixture("gap-700-consolas14-dark.png", 8);
}

#[test]
fn reads_isolated_code_tokens() {
    assert_fixture("gap-800-courier11-dark.png", 8);
}

#[test]
fn reads_text_in_bordered_controls() {
    assert_fixture("frame-1100-segoe14-light.png", 8);
}

#[test]
fn reads_labels_beside_icons() {
    assert_fixture("icon-segoe12-big-dark.png", 4);
}

#[test]
fn reads_sparse_text_at_tile_seams() {
    const SOURCE_ROWS: usize = 38;
    const SOURCE_SEAM_COLUMN: u32 = 61;
    const TOP_MARGIN_IN_LAST_TILE: u32 = 28;

    let case = fixture_dir().join("hard/ui-light-9px.png");
    let ((width, _), rgba) = png(&case);
    let size = (2560, 1440);
    let (xs, ys) = pipeline::tile_axes(size);
    let left = (xs[0].core_end - SOURCE_SEAM_COLUMN) as usize;
    let top = (ys.last().unwrap().start + TOP_MARGIN_IN_LAST_TILE) as usize;
    let mut canvas = vec![255; (size.0 * size.1 * 4) as usize];
    let source_stride = width as usize * 4;
    let target_stride = size.0 as usize * 4;
    for (y, row) in rgba
        .chunks_exact(source_stride)
        .take(SOURCE_ROWS)
        .enumerate()
    {
        let offset = (top + y) * target_stride + left * 4;
        canvas[offset..offset + source_stride].copy_from_slice(row);
    }
    let lines = read(&Reader::shared(), size, canvas).unwrap();
    let expected = fs::read_to_string(case.with_extension("txt")).unwrap();
    let expected = collapsed(&expected.lines().take(2).collect::<Vec<_>>().join("\n"));
    assert_eq!(errors(&expected, &collapsed(&text(&lines))), 0);
}

#[test]
fn reads_wide_code_strips() {
    let reader = Reader::shared();
    let case = fixture_dir().join("wide-3440-code13.png");
    let ((width, _), rgba) = png(&case);
    let expected = fs::read_to_string(case.with_extension("txt")).unwrap();
    for (height, rows, limit) in [(168, 8, 4), (52, 2, 3)] {
        let pixels = rgba[..(width * height * 4) as usize].to_vec();
        let lines = read(&reader, (width, height), pixels).unwrap();
        let expected = collapsed(&expected.lines().take(rows).collect::<Vec<_>>().join("\n"));
        let errors = errors(&expected, &collapsed(&text(&lines)));
        let count = expected.len();
        eprintln!("{width}x{height} {errors}/{count}");
        assert!(
            errors <= limit,
            "{width}x{height} {errors}/{count}, limit {limit}"
        );
    }
}

#[test]
fn returns_no_lines_for_an_empty_image() {
    let reader = Reader::shared();
    assert!(read(&reader, (0, 0), Vec::new()).unwrap().is_empty());
    assert!(
        read(&reader, (64, 32), vec![255; 64 * 32 * 4])
            .unwrap()
            .is_empty()
    );
}

#[test]
fn completes_a_panicked_read_and_keeps_processing_jobs() {
    let (jobs, receiver) = mpsc::channel();
    let (results, completed) = mpsc::channel();
    for size in [(1, 1), (2, 1)] {
        let results = results.clone();
        jobs.send(Job {
            size,
            rgba: Vec::new(),
            done: Box::new(move |result| results.send(result).unwrap()),
        })
        .unwrap();
    }
    drop(jobs);
    drop(results);

    run(Weak::new(), receiver, || {
        let mut healthy = true;
        Ok(move |size, _| {
            assert!(healthy);
            if size == (1, 1) {
                healthy = false;
                panic!("inference panicked");
            }
            Ok(vec![Line {
                text: "next job".into(),
                rect: Rect {
                    min: (0, 0),
                    max: size,
                },
            }])
        })
    });

    assert!(matches!(completed.recv(), Ok(Err(Error::WorkerPanicked))));
    assert_eq!(text(&completed.recv().unwrap().unwrap()), "next job");
    assert!(completed.recv().is_err());
}

#[test]
fn prints_rows_top_to_bottom_and_boxes_left_to_right() {
    let line = |s: &str, min, max| Line {
        text: s.to_owned(),
        rect: Rect { min, max },
    };
    let lines = [
        line("next row", (0, 24), (40, 39)),
        line("right", (90, 5), (130, 15)),
        line("left", (0, 7), (70, 19)),
    ];
    assert_eq!(text(&lines), "left right\nnext row");
    assert_eq!(text(&[]), "");
}

#[test]
#[ignore = "requires a DirectX device"]
fn scores_each_device() {
    for device in [Device::Gpu, Device::Cpu] {
        eprintln!("{device:?}");
        hard_set(&Reader::with_device(device));
    }
}

#[test]
#[ignore = "run in release mode on a machine with a DirectX device"]
fn measures_cold_and_warm_reads() {
    let case = hard_fixtures()
        .into_iter()
        .find(|path| path.ends_with("code-dark-11px.png"))
        .unwrap();
    let (size, rgba) = png(&case);
    let devices = [Device::Gpu, Device::Cpu];
    let mut results = [[Vec::new(), Vec::new()], [Vec::new(), Vec::new()]];
    for run in 0..5 {
        for i in [run % 2, 1 - run % 2] {
            let reader = Reader::with_device(devices[i]);
            for samples in &mut results[i] {
                let input = rgba.clone();
                let start = Instant::now();
                let lines = read(&reader, size, input).unwrap();
                samples.push(start.elapsed().as_millis());
                assert!(score(&case, size, &lines).0 <= 10);
            }
        }
    }
    for (device, readings) in devices.into_iter().zip(results.iter_mut()) {
        for (kind, samples) in ["cold", "warm"].into_iter().zip(readings) {
            samples.sort_unstable();
            eprintln!(
                "{device:?} {kind} median={} ms samples={samples:?}",
                samples[2]
            );
        }
    }
}
