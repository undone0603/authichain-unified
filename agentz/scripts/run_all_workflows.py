import os
import sys
from pathlib import Path
from agentz.core.modes import Mode
from agentz.core.runner import execute, load_registry

def run_all_workflows():
    # Adjusted to root directory relative path
    handlers_dir = Path("agentz/workflows/handlers")
    log_file = Path("workflow_execution_summary.log")
    registry = load_registry()
    
    with open(log_file, "w") as f:
        f.write("Workflow Execution Summary\n")
        f.write("==========================\n")
        
        for handler_file in sorted(handlers_dir.glob("*.py")):
            if handler_file.name in ["__init__.py", "composite.py"]:
                continue
            
            workflow_id = handler_file.stem
            f.write(f"Launching workflow: {workflow_id}... ")
            f.flush()
            
            try:
                # Never import and invoke a handler directly. Resolve it through
                # the canonical registry and runner so the shared SI boundary
                # can authorize or HOLD the dispatch.
                workflow = registry.get(workflow_id)
                if workflow is None:
                    f.write("BLOCKED: no canonical registry entry; SI dispatch not attempted\n")
                    continue
                result = execute(workflow, Mode.AUTO, verbose=False)
                if result.status == "blocked":
                    f.write(f"BLOCKED: {result.notes}\n")
                elif result.status == "ok":
                    f.write(f"SUCCESS: {result.notes}\n")
                else:
                    f.write(f"{result.status.upper()}: {result.notes or result.error or ''}\n")
            
            except Exception as e:
                f.write(f"FAILED: {e}\n")
                print(f"Workflow {workflow_id} failed: {e}")
                # Stop if any critical workflow fails
                sys.exit(1)

if __name__ == "__main__":
    run_all_workflows()
