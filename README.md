# Siebel Open UI PM/PR Performance Logger

Logs the START and END time (and duration) of every Presentation Model (PM) and Physical Renderer (PR) method in the application, from a single file. No changes are needed in individual PM/PR files. Timings can go to the browser console and, optionally, to the Siebel server log.

## How it works

- `perflogger.js` patches `SiebelAppFacade.PresentationModel.prototype.Init` and `SiebelAppFacade.PhysicalRenderer.prototype.Init`.
- When any PM or PR initialises, the patch wraps all of that object's methods (including inherited ones) with START/END timing.
- `ExecuteMethod` is wrapped separately, so methods registered with `AddMethod` are covered too.
- Log lines are buffered and sent to a business service in batches, asynchronously, so logging does not slow the UI.

## Files

| File | Purpose |
|---|---|
| `perflogger.js` | Client-side logger (this is the only file you register) |
| `PerfLog Service` | Server-side business service that writes lines to the Siebel log (script below) |

## Setup

### 1. Deploy the JS file

Copy `perflogger.js` to the custom scripts folder of your Siebel web server, for example:

```
<SIEBEL_ROOT>/siebsrvr/WEBMASTER/<build>/scripts/siebel/custom/perflogger.js
```

(Use the path convention your project already uses for custom Open UI files.)

### 2. Register it so it loads for every view

Use the postload route so it runs before any PM/PR is created:

1. In Siebel Tools or the client, go to **Administration - Application > Manifest Files** and add a file entry with the path `siebel/custom/perflogger.js`.
2. Go to **Manifest Administration**, and under **UI Objects** add an entry:
   - Type: `Application`
   - Usage Type: `Common`
   - Object Expression: your application name (e.g. `Siebel Universal Agent`), or leave the expression so it applies to the whole app
3. Add the file to that entry in **Object Expressions > Files** and set the sequence so it loads early.

Alternatively, add it to the application's postload file list (`custom_manifest` approach). Either way, the file must load once per session, before views open.

Then clear the browser cache and the Siebel web server's cached files, and restart the web server if needed.

### 3. Create the server-side business service (for server log output)

Skip this step if you only want console output (set `localStorage.perfServer = "0"`).

In Siebel Tools, create a Business Service named `PerfLog Service` with a method `Log` and this script:

```javascript
function Service_PreInvokeMethod(MethodName, Inputs, Outputs) {
  if (MethodName == "Log") {
    var n = parseInt(Inputs.GetProperty("Count"));
    TheApplication().TraceOn("PERF_" + TheApplication().LoginName() + ".log", "Allocation", "All");
    for (var i = 0; i < n; i++) {
      TheApplication().Trace(Inputs.GetProperty("L" + i));
    }
    TheApplication().TraceOff();
    return (CancelOperation);
  }
  return (ContinueOperation);
}
```

Then:

1. Compile it into the SRF and deploy.
2. Make sure the service can be called from the client. If your environment restricts business services, add `PerfLog Service` to the allowed list (Client-side business service access / the Business Service Access configuration for your responsibility).
3. Check that a file such as `PERF_<LoginName>.log` appears in the Object Manager's log directory after you use the application. `TraceOn`/`Trace` behaviour differs between versions, so confirm this in your environment. If you prefer, change only this one script to write to a database table or another log. The client side does not need to change.

## Usage

Open the application and navigate normally. Each method produces two lines:

```
2026-11-29T10:15:02.331Z | START | PM:Account List Applet.ShowSelection | view=Account List View
2026-11-29T10:15:02.349Z | END   | PM:Account List Applet.ShowSelection | 17.85 ms | view=Account List View
```

Nested calls are indented so you can see the call hierarchy.

In the console, filter with `[PERF]`. On the server, open the `PERF_<user>.log` file.

### Runtime switches

Set these in the browser console and reload the page. They need no code change:

| Setting | Effect |
|---|---|
| `localStorage.perfLog = "0"` | Turn the logger off completely |
| `localStorage.perfServer = "0"` | Console only, no server calls |
| `localStorage.perfConsole = "0"` | Server only, no console output |
| `localStorage.perfMinMs = "10"` | Only send END lines of 10 ms or more to the server (START lines are always sent) |
| `localStorage.perfFilter = "Account,Contact"` | Only instrument PM/PR whose name contains one of these words |

To reset a setting: `localStorage.removeItem("perfLog")`.

### Defaults you can edit in the file

In the `CFG` object at the top of `perflogger.js`:

- `flushSize` (default 50) and `flushEveryMs` (default 5000): how often buffered lines are sent.
- `maxBuffer` (default 2000): cap on buffered lines if the server is slow.
- `skip`: method names that are not instrumented. Add very chatty methods here to cut noise.

### Force a flush manually

```javascript
SiebelAppFacade.PerfLogger.flush();
```

## Known limitations

- **Child `Init` is not timed.** The child's own `Init` runs before the base `Init` that applies the wrapping. Only methods called after the base `Init` are measured.
- **Only synchronous time is measured.** Time spent in AJAX calls or `setTimeout` callbacks started by a method is not included in that method's duration.
- **Volume.** Logging every method generates a lot of data. Use `perfFilter`, `perfMinMs` and `skip` to reduce it, and keep server logging off in production unless you are diagnosing an issue.
- **Page unload.** Lines still in the buffer when the tab closes may be lost, because an async call during `beforeunload` is not guaranteed to complete.
- **Version differences.** The `async` option for `InvokeMethod` and the base `Init` signatures can vary by Innovation Pack. If the flush call blocks the UI in your version, test it and consider a larger `flushSize`.
- **Instance-level wrapping.** Methods are wrapped on the instance, so code that holds a reference to the original function (captured before `Init`) will bypass the timing.

## Troubleshooting

| Symptom | Check |
|---|---|
| No `[PERF]` lines in console | File not loaded: check the manifest entry and clear caches. Check `localStorage.perfLog` is not `"0"` |
| Console works, no server file | Business service not compiled or deployed, not allowed for the responsibility, or the log directory is not writable. Check the browser Network tab for the service call and any error |
| UI feels slow | Reduce volume with `perfFilter` and `perfMinMs`, or set `perfServer = "0"` |
| Errors about `SiebelAppFacade.PresentationModel` | The file is loading too early or on a page before Open UI is initialised. Move it to the postload sequence |
