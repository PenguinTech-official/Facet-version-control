// Facet's thumbnail handler for Windows Explorer: SVG drawings (Direct2D) and the first page of PDFs
// (Windows.Data.Pdf). Only Windows' own APIs; no other libraries. Explorer runs it in its isolated thumbnail
// process and hands it the file as a stream, so it never sees paths or writes anything.
//
// Built by scripts/build-thumbs.mjs (MSVC); registered by the installer (build/installer.nsh).

#include <windows.h>
#include <shlwapi.h>
#include <thumbcache.h>
#include <wincodec.h>
#include <d2d1_3.h>
#include <new>
#include <string>
#include <thread>
#include <vector>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Data.Pdf.h>
#include <winrt/Windows.Storage.Streams.h>

#pragma comment(lib, "shlwapi.lib")
#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "d2d1.lib")
#pragma comment(lib, "windowsapp.lib")
#pragma comment(lib, "gdi32.lib")
#pragma comment(lib, "ole32.lib")

// {6E1F8C2A-4B3D-4F5E-9A7B-0C1D2E3F4A5B}
static const CLSID CLSID_FacetThumbs = {0x6e1f8c2a, 0x4b3d, 0x4f5e, {0x9a, 0x7b, 0x0c, 0x1d, 0x2e, 0x3f, 0x4a, 0x5b}};

static long g_objects = 0;
static long g_locks = 0;
static const size_t MAX_BYTES = 64 * 1024 * 1024;

// ---------- WIC bitmap -> 32-bit DIB for Explorer ----------

static HRESULT ToHBitmap(IWICBitmapSource* src, UINT cx, HBITMAP* out) {
  IWICImagingFactory* wic = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&wic));
  if (FAILED(hr)) return hr;
  UINT w = 0, h = 0;
  src->GetSize(&w, &h);
  IWICBitmapSource* sized = src;
  IWICBitmapScaler* scaler = nullptr;
  if (w > cx || h > cx) {
    double k = (double)cx / (w > h ? w : h);
    UINT nw = (UINT)(w * k) ? (UINT)(w * k) : 1, nh = (UINT)(h * k) ? (UINT)(h * k) : 1;
    if (SUCCEEDED(wic->CreateBitmapScaler(&scaler)) && SUCCEEDED(scaler->Initialize(src, nw, nh, WICBitmapInterpolationModeFant))) {
      sized = scaler;
      w = nw;
      h = nh;
    }
  }
  IWICFormatConverter* conv = nullptr;
  hr = wic->CreateFormatConverter(&conv);
  if (SUCCEEDED(hr)) hr = conv->Initialize(sized, GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom);
  if (SUCCEEDED(hr)) {
    BITMAPINFO bi = {};
    bi.bmiHeader.biSize = sizeof(bi.bmiHeader);
    bi.bmiHeader.biWidth = (LONG)w;
    bi.bmiHeader.biHeight = -(LONG)h;
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;
    void* bits = nullptr;
    HBITMAP bmp = CreateDIBSection(nullptr, &bi, DIB_RGB_COLORS, &bits, nullptr, 0);
    if (!bmp) hr = E_OUTOFMEMORY;
    else {
      hr = conv->CopyPixels(nullptr, w * 4, w * 4 * h, (BYTE*)bits);
      if (SUCCEEDED(hr)) *out = bmp;
      else DeleteObject(bmp);
    }
  }
  if (conv) conv->Release();
  if (scaler) scaler->Release();
  wic->Release();
  return hr;
}

// ---------- SVG ----------

static HRESULT RenderSvg(const std::vector<BYTE>& data, UINT cx, HBITMAP* out) {
  IStream* stream = SHCreateMemStream(data.data(), (UINT)data.size());
  if (!stream) return E_OUTOFMEMORY;
  IWICImagingFactory* wic = nullptr;
  ID2D1Factory1* d2d = nullptr;
  IWICBitmap* bitmap = nullptr;
  ID2D1RenderTarget* rt = nullptr;
  ID2D1DeviceContext5* dc = nullptr;
  ID2D1SvgDocument* svg = nullptr;
  HRESULT hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&wic));
  if (SUCCEEDED(hr)) hr = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, __uuidof(ID2D1Factory1), nullptr, (void**)&d2d);
  if (SUCCEEDED(hr)) hr = wic->CreateBitmap(cx, cx, GUID_WICPixelFormat32bppPBGRA, WICBitmapCacheOnLoad, &bitmap);
  if (SUCCEEDED(hr)) {
    D2D1_RENDER_TARGET_PROPERTIES props = D2D1::RenderTargetProperties(D2D1_RENDER_TARGET_TYPE_SOFTWARE, D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_PREMULTIPLIED));
    hr = d2d->CreateWicBitmapRenderTarget(bitmap, props, &rt);
  }
  if (SUCCEEDED(hr)) hr = rt->QueryInterface(IID_PPV_ARGS(&dc)); // SVG needs Windows 10 1703 or later
  if (SUCCEEDED(hr)) hr = dc->CreateSvgDocument(stream, D2D1::SizeF((float)cx, (float)cx), &svg);
  if (SUCCEEDED(hr)) {
    // Fit the drawing: a viewBox scales by itself; with only width and height, make them the viewBox.
    ID2D1SvgElement* root = nullptr;
    svg->GetRoot(&root);
    if (root) {
      D2D1_SVG_VIEWBOX box = {};
      if (FAILED(root->GetAttributeValue(L"viewBox", D2D1_SVG_ATTRIBUTE_POD_TYPE_VIEWBOX, &box, sizeof(box))) || box.width <= 0 || box.height <= 0) {
        float w = 0, h = 0;
        D2D1_SVG_LENGTH lw = {}, lh = {};
        if (SUCCEEDED(root->GetAttributeValue(L"width", D2D1_SVG_ATTRIBUTE_POD_TYPE_LENGTH, &lw, sizeof(lw)))) w = lw.value;
        if (SUCCEEDED(root->GetAttributeValue(L"height", D2D1_SVG_ATTRIBUTE_POD_TYPE_LENGTH, &lh, sizeof(lh)))) h = lh.value;
        if (w > 0 && h > 0) {
          D2D1_SVG_VIEWBOX vb = {0, 0, w, h};
          root->SetAttributeValue(L"viewBox", D2D1_SVG_ATTRIBUTE_POD_TYPE_VIEWBOX, &vb, sizeof(vb));
        }
      }
      D2D1_SVG_LENGTH full = {100.0f, D2D1_SVG_LENGTH_UNITS_PERCENTAGE};
      root->SetAttributeValue(L"width", D2D1_SVG_ATTRIBUTE_POD_TYPE_LENGTH, &full, sizeof(full));
      root->SetAttributeValue(L"height", D2D1_SVG_ATTRIBUTE_POD_TYPE_LENGTH, &full, sizeof(full));
      root->Release();
    }
    dc->BeginDraw();
    dc->Clear(D2D1::ColorF(0, 0, 0, 0));
    dc->DrawSvgDocument(svg);
    hr = dc->EndDraw();
  }
  if (SUCCEEDED(hr)) hr = ToHBitmap(bitmap, cx, out);
  if (svg) svg->Release();
  if (dc) dc->Release();
  if (rt) rt->Release();
  if (bitmap) bitmap->Release();
  if (d2d) d2d->Release();
  if (wic) wic->Release();
  stream->Release();
  return hr;
}

// ---------- PDF (first page) ----------

static HRESULT RenderPdfToPng(const std::vector<BYTE>& data, UINT cx, std::vector<BYTE>& png) {
  using namespace winrt;
  using namespace winrt::Windows::Storage::Streams;
  using namespace winrt::Windows::Data::Pdf;
  HRESULT result = E_FAIL;
  // The WinRT calls block, which isn't allowed on Explorer's thread: run them on a thread of our own.
  std::thread worker([&] {
    try {
      init_apartment(apartment_type::multi_threaded);
      InMemoryRandomAccessStream input;
      DataWriter writer(input);
      writer.WriteBytes(array_view<const uint8_t>(data.data(), data.data() + data.size()));
      writer.StoreAsync().get();
      writer.DetachStream();
      input.Seek(0);
      PdfDocument doc = PdfDocument::LoadFromStreamAsync(input).get();
      if (doc.PageCount() == 0) return;
      PdfPage page = doc.GetPage(0);
      auto size = page.Size();
      PdfPageRenderOptions options;
      if (size.Width >= size.Height) options.DestinationWidth(cx);
      else options.DestinationHeight(cx);
      options.BackgroundColor(winrt::Windows::UI::Color{255, 255, 255, 255});
      InMemoryRandomAccessStream output;
      page.RenderToStreamAsync(output, options).get();
      DataReader reader(output.GetInputStreamAt(0));
      uint32_t n = (uint32_t)output.Size();
      reader.LoadAsync(n).get();
      png.resize(n);
      reader.ReadBytes(png);
      result = S_OK;
    } catch (...) {
      result = E_FAIL;
    }
    uninit_apartment();
  });
  worker.join();
  return result;
}

static HRESULT RenderPdf(const std::vector<BYTE>& data, UINT cx, HBITMAP* out) {
  std::vector<BYTE> png;
  HRESULT hr = RenderPdfToPng(data, cx, png);
  if (FAILED(hr) || png.empty()) return FAILED(hr) ? hr : E_FAIL;
  IStream* stream = SHCreateMemStream(png.data(), (UINT)png.size());
  if (!stream) return E_OUTOFMEMORY;
  IWICImagingFactory* wic = nullptr;
  IWICBitmapDecoder* dec = nullptr;
  IWICBitmapFrameDecode* frame = nullptr;
  hr = CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&wic));
  if (SUCCEEDED(hr)) hr = wic->CreateDecoderFromStream(stream, nullptr, WICDecodeMetadataCacheOnDemand, &dec);
  if (SUCCEEDED(hr)) hr = dec->GetFrame(0, &frame);
  if (SUCCEEDED(hr)) hr = ToHBitmap(frame, cx, out);
  if (frame) frame->Release();
  if (dec) dec->Release();
  if (wic) wic->Release();
  stream->Release();
  return hr;
}

// ---------- the COM object ----------

class Thumbs : public IInitializeWithStream, public IThumbnailProvider {
  long refs_ = 1;
  std::vector<BYTE> data_;

 public:
  Thumbs() { InterlockedIncrement(&g_objects); }
  virtual ~Thumbs() { InterlockedDecrement(&g_objects); }

  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) {
    static const QITAB qit[] = {QITABENT(Thumbs, IInitializeWithStream), QITABENT(Thumbs, IThumbnailProvider), {0}};
    return QISearch(this, qit, riid, ppv);
  }
  IFACEMETHODIMP_(ULONG) AddRef() { return InterlockedIncrement(&refs_); }
  IFACEMETHODIMP_(ULONG) Release() {
    long n = InterlockedDecrement(&refs_);
    if (!n) delete this;
    return n;
  }

  IFACEMETHODIMP Initialize(IStream* stream, DWORD) {
    if (!stream || !data_.empty()) return E_UNEXPECTED;
    BYTE buf[64 * 1024];
    ULONG got = 0;
    for (;;) {
      HRESULT hr = stream->Read(buf, sizeof(buf), &got);
      if (FAILED(hr)) return hr;
      if (!got) break;
      if (data_.size() + got > MAX_BYTES) return E_OUTOFMEMORY;
      data_.insert(data_.end(), buf, buf + got);
      if (hr == S_FALSE) break;
    }
    return data_.empty() ? E_FAIL : S_OK;
  }

  IFACEMETHODIMP GetThumbnail(UINT cx, HBITMAP* bmp, WTS_ALPHATYPE* alpha) {
    if (!bmp || !alpha || !cx) return E_INVALIDARG;
    *bmp = nullptr;
    if (data_.size() >= 5 && memcmp(data_.data(), "%PDF-", 5) == 0) {
      *alpha = WTSAT_RGB;
      return RenderPdf(data_, cx, bmp);
    }
    // SVG: text with an <svg element near the start.
    std::string head(data_.begin(), data_.begin() + (data_.size() < 4096 ? data_.size() : 4096));
    if (head.find("<svg") != std::string::npos) {
      *alpha = WTSAT_ARGB;
      return RenderSvg(data_, cx, bmp);
    }
    return E_FAIL;
  }
};

class Factory : public IClassFactory {
 public:
  IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) {
    static const QITAB qit[] = {QITABENT(Factory, IClassFactory), {0}};
    return QISearch(this, qit, riid, ppv);
  }
  IFACEMETHODIMP_(ULONG) AddRef() { return 2; }
  IFACEMETHODIMP_(ULONG) Release() { return 1; }
  IFACEMETHODIMP CreateInstance(IUnknown* outer, REFIID riid, void** ppv) {
    if (outer) return CLASS_E_NOAGGREGATION;
    Thumbs* t = new (std::nothrow) Thumbs();
    if (!t) return E_OUTOFMEMORY;
    HRESULT hr = t->QueryInterface(riid, ppv);
    t->Release();
    return hr;
  }
  IFACEMETHODIMP LockServer(BOOL lock) {
    if (lock) InterlockedIncrement(&g_locks);
    else InterlockedDecrement(&g_locks);
    return S_OK;
  }
};

static Factory g_factory;

STDAPI DllGetClassObject(REFCLSID clsid, REFIID riid, void** ppv) {
  if (!IsEqualCLSID(clsid, CLSID_FacetThumbs)) return CLASS_E_CLASSNOTAVAILABLE;
  return g_factory.QueryInterface(riid, ppv);
}

STDAPI DllCanUnloadNow() { return g_objects == 0 && g_locks == 0 ? S_OK : S_FALSE; }

BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
  if (reason == DLL_PROCESS_ATTACH) DisableThreadLibraryCalls(module);
  return TRUE;
}
