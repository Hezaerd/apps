# Third-party notices

The PP-OCRv6 small detector and medium recognizer are from Baidu's PaddleOCR
project. RapidAI converted the models to ONNX and distributes them with RapidOCR.
The models are licensed under the Apache License, Version 2.0.

- [PaddleOCR license](https://github.com/PaddlePaddle/PaddleOCR/blob/main/LICENSE)
- [RapidOCR license](https://github.com/RapidAI/RapidOCR/blob/main/LICENSE)
- [PP-OCRv6 small detector](https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/det/PP-OCRv6_det_small.onnx)
- [PP-OCRv6 medium recognizer](https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx/PP-OCRv6/rec/PP-OCRv6_rec_medium.onnx)

Aperture changes the ONNX IR version field from 10 to 9 for Windows ML
compatibility.
