use windows::AI::MachineLearning::{
    LearningModel, LearningModelBinding, LearningModelDevice, LearningModelDeviceKind,
    LearningModelSession, TensorFloat,
};
use windows::Storage::Streams::{
    DataWriter, InMemoryRandomAccessStream, RandomAccessStreamReference,
};
use windows::Win32::Foundation::E_FAIL;
use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
use windows::core::{Error as WinError, HRESULT, HSTRING, Interface, h};

use super::Error;

const INPUT_TENSOR_NAME: &HSTRING = h!("x");
const OUTPUT_TENSOR_NAME: &HSTRING = h!("fetch_name_0");

pub(super) struct Apartment;

impl Apartment {
    pub(super) fn new() -> windows::core::Result<Self> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Device {
    Auto,
    #[cfg(test)]
    Gpu,
    Cpu,
}

impl Device {
    pub(super) fn create(self) -> windows::core::Result<LearningModelDevice> {
        let kind = if self == Self::Cpu {
            LearningModelDeviceKind::Cpu
        } else {
            LearningModelDeviceKind::DirectXHighPerformance
        };
        LearningModelDevice::Create(kind)
    }
}

pub(super) fn load(bytes: &[u8]) -> windows::core::Result<LearningModel> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    LearningModel::LoadFromStream(&RandomAccessStreamReference::CreateFromStream(&stream)?)
}

pub(super) fn evaluate<const N: usize>(
    session: &LearningModelSession,
    shape: &[i64],
    input: &[f32],
) -> Result<([usize; N], Vec<f32>), Error> {
    evaluate_winml(session, shape, input).map_err(|source| Error::Model {
        operation: "evaluate OCR model",
        source,
    })
}

fn evaluate_winml<const N: usize>(
    session: &LearningModelSession,
    shape: &[i64],
    input: &[f32],
) -> windows::core::Result<([usize; N], Vec<f32>)> {
    let input = TensorFloat::CreateFromShapeArrayAndDataArray(shape, input)?;
    let binding = LearningModelBinding::CreateFromSession(session)?;
    binding.Bind(INPUT_TENSOR_NAME, &input)?;
    let result = session.Evaluate(&binding, &HSTRING::new())?;
    if !result.Succeeded()? {
        return Err(WinError::from_hresult(HRESULT(result.ErrorStatus()?)));
    }
    let tensor: TensorFloat = result.Outputs()?.Lookup(OUTPUT_TENSOR_NAME)?.cast()?;
    let dims = tensor.Shape()?;
    let view = tensor.GetAsVectorView()?;
    let mut shape = [0; N];
    let mut data = vec![0.0; view.Size()? as usize];
    if dims.Size()? as usize != N || view.GetMany(0, &mut data)? as usize != data.len() {
        return Err(WinError::new(E_FAIL, "invalid OCR tensor output"));
    }
    for (i, dim) in shape.iter_mut().enumerate() {
        *dim = usize::try_from(dims.GetAt(i as u32)?)
            .map_err(|_| WinError::new(E_FAIL, "invalid OCR tensor dimension"))?;
    }
    Ok((shape, data))
}
