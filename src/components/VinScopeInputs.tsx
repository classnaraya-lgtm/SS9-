import React, { useMemo } from 'react';
import { VehicleModel } from '../types';
import { extractVehicleVins, parseVinListInput } from '../utils/vehicleMatcher';

interface VinScopeInputsProps {
  vehicles: VehicleModel[];
  selectedVehicleIds?: string[];
  includeVinsText: string;
  excludeVinsText: string;
  onChangeIncludeVinsText: (val: string) => void;
  onChangeExcludeVinsText: (val: string) => void;
}

export const VinScopeInputs: React.FC<VinScopeInputsProps> = ({
  vehicles,
  selectedVehicleIds = [],
  includeVinsText,
  excludeVinsText,
  onChangeIncludeVinsText,
  onChangeExcludeVinsText,
}) => {
  const quickVins = useMemo(() => {
    const sourceVehicles =
      selectedVehicleIds.length > 0
        ? vehicles.filter((v) => selectedVehicleIds.includes(v.id))
        : vehicles;
    const all: string[] = [];
    for (const v of sourceVehicles) {
      for (const vin of extractVehicleVins(v.chassisCode)) {
        if (!all.includes(vin)) all.push(vin);
      }
    }
    return all;
  }, [vehicles, selectedVehicleIds]);

  const toggleVinInText = (currentText: string, vin: string, setter: (v: string) => void) => {
    const list = parseVinListInput(currentText);
    if (list.includes(vin)) {
      setter(list.filter((x) => x !== vin).join(', '));
    } else {
      setter([...list, vin].join(', '));
    }
  };

  return (
    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
      <div>
        <div className="font-semibold text-slate-800">
          Kekhususan / Pengecualian VIN (Opsional — untuk unit sama beda spek)
        </div>
        <p className="text-[11px] text-slate-500">
          Biarkan kosong jika berlaku untuk semua VIN pada model di atas.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div>
          <label className="block font-semibold text-slate-700 mb-1">
            Khusus VIN Tertentu
          </label>
          <input
            type="text"
            value={includeVinsText}
            onChange={(e) => onChangeIncludeVinsText(e.target.value.toUpperCase())}
            placeholder="Kosong = semua VIN (atau isi: 5482911)"
            className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-mono uppercase text-[11px]"
          />
          {quickVins.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {quickVins.slice(0, 6).map((vin) => {
                const active = parseVinListInput(includeVinsText).includes(vin);
                return (
                  <button
                    key={`inc_${vin}`}
                    type="button"
                    onClick={() => toggleVinInText(includeVinsText, vin, onChangeIncludeVinsText)}
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${
                      active
                        ? 'bg-[#041E42] text-white border-[#041E42]'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {vin.length > 8 ? `...${vin.slice(-7)}` : vin}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">
            Kecuali VIN (Disembunyikan)
          </label>
          <input
            type="text"
            value={excludeVinsText}
            onChange={(e) => onChangeExcludeVinsText(e.target.value.toUpperCase())}
            placeholder="VIN yang tidak memakai item ini"
            className="w-full border border-slate-300 bg-white rounded-md px-2.5 py-1.5 font-mono uppercase text-[11px]"
          />
          {quickVins.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {quickVins.slice(0, 6).map((vin) => {
                const active = parseVinListInput(excludeVinsText).includes(vin);
                return (
                  <button
                    key={`exc_${vin}`}
                    type="button"
                    onClick={() => toggleVinInText(excludeVinsText, vin, onChangeExcludeVinsText)}
                    className={`px-1.5 py-0.5 rounded border font-mono text-[10px] cursor-pointer ${
                      active
                        ? 'bg-[#D6001C] text-white border-[#D6001C]'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {vin.length > 8 ? `...${vin.slice(-7)}` : vin}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
